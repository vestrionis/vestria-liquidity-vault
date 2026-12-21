// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {VestriaLiquidityPool} from "./VestriaLiquidityPool.sol";

/// @title Vestria Liquidity Vault
/// @notice Immediate-start term vault for single-asset BNB or USDC deposits with non-transferable receipt NFTs.
///
/// Asset models:
///  - USDC terms: in the same transaction 25% of the deposit (RESERVE_BPS = 2500) is sent to the
///    operator reserve treasury as liquidity reserve and 75% is forwarded to the segregated
///    VestriaLiquidityPool. At maturity the holder redeems the deployed 75% from the pool plus
///    funded earnings. The operator returns the 25% liquidity reserve into the vault as funded
///    earnings, so active receipts reach a 100% deposit payout at maturity (plus any additional
///    funded earnings, subject to rounding dust).
///  - BNB terms (native, treasury-managed): 100% of the deposit is sent to the operator reserve
///    treasury. BNB is an asset, not e-money; the treasury can manage/swap it as needed and swap
///    it back for repayment. At maturity the payout is funded back into the vault and distributed
///    pro-rata over active BNB principal. Redemption requires the funded payout to cover at least
///    the receipt's full principal, so a BNB receipt always returns 100% of the deposit plus any
///    additional funded earnings.
///
/// Flow:
///  1. A customer deposits one asset (BNB or USDC) for a configured term. The lock and maturity
///     start immediately at deposit. There is no activation step, no activation window and no
///     early refund. A non-transferable ERC-721 receipt is minted.
///  2. Funding (anyone, usually the operator, from the treasury / actual revenue) for a term:
///     the full funded amount increases accEarningsPerShare for that term and is distributed
///     pro-rata across the earnings base (USDC: deployed 75% principal; BNB: active 100%
///     principal). There is no protocol fee. New receipts do not participate in earlier funding.
///  3. After maturity the holder calls redeem. USDC: deployed 75% from the pool + funded earnings
///     (liquidity reserve return + additional earnings). BNB: funded payout (must cover at least
///     the full principal). The receipt is burned.
///
/// Trust boundaries:
///  - The owner (project launch: operator wallet) configures terms and can pause new deposits.
///    The owner cannot withdraw pool principal or funded payouts to arbitrary addresses.
///  - USDC, reserveTreasury and the pool are immutable. There is no upgrade path and no rescue
///    function for tokens sent outside the defined flows.
///  - Receipts are soulbound: transfers and approvals are disabled.
///  - No fixed rate, no range and no guaranteed return are coded. Additional earnings exist only
///    when and to the extent they are actually funded.
contract VestriaLiquidityVault is ERC721, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Strings for uint256;

    uint256 public constant BPS = 10_000;
    /// @notice USDC terms: share of every deposit sent to the reserve treasury as liquidity reserve.
    /// BNB (native) terms are treasury-managed and send 100% of the deposit to the reserve treasury.
    uint256 public constant RESERVE_BPS = 2_500;
    uint256 public constant MAX_TERMS = 16;
    uint256 public constant MAX_PAGE = 100;
    uint256 private constant EPS_SCALE = 1e18;

    enum Status {
        Active,
        Redeemed
    }

    struct Term {
        address asset; // address(0) = native BNB (treasury-managed), otherwise the pinned USDC token
        uint32 duration; // lock duration in seconds, starts at deposit
        uint256 minDeposit;
        uint256 cap; // maximum outstanding principal (100% of active deposits) for this term
        bool active;
    }

    struct Deposit {
        address asset;
        uint256 principal; // full deposit = reserve + deployed
        uint256 reserve; // USDC: 25% liquidity reserve sent to reserveTreasury at deposit; BNB: 100% (treasury-managed)
        uint256 deployed; // USDC: 75% held by the liquidity pool until maturity; BNB: 0
        uint256 earningsDebt; // snapshot of accEarningsPerShare at deposit * shareBase / 1e18
        uint32 termId;
        uint64 depositedAt;
        uint64 maturity;
        Status status;
    }

    /// @notice Pinned BEP-20 USDC token used for token-denominated terms.
    IERC20 public immutable usdc;
    /// @notice Operator reserve treasury: receives the 25% USDC liquidity reserve and 100% of BNB deposits.
    address public immutable reserveTreasury;
    /// @notice Segregated liquidity pool contract created by this vault (holds deployed USDC principal).
    VestriaLiquidityPool public immutable pool;

    Term[] private _terms;
    mapping(uint256 => Deposit) private _deposits;
    /// @notice Outstanding principal (100% of active deposits) per term, used for caps and BNB funding shares.
    mapping(uint256 => uint256) public termPrincipal;
    /// @notice Deployed principal (75% of active USDC deposits) per term, used for USDC funding shares.
    mapping(uint256 => uint256) public termDeployed;
    /// @notice Cumulative funded amounts per unit of earnings base (scaled by 1e18).
    /// USDC: per unit of deployed 75% principal. BNB: per unit of active 100% principal.
    mapping(uint256 => uint256) public accEarningsPerShare;
    uint256 public nextTokenId = 1;
    /// @notice When true, new deposits are blocked. Funding and redemptions stay open.
    bool public depositsPaused;

    event TermConfigured(
        uint256 indexed termId,
        address indexed asset,
        uint32 duration,
        uint256 minDeposit,
        uint256 cap,
        bool active
    );
    event Deposited(
        uint256 indexed tokenId,
        address indexed depositor,
        uint256 indexed termId,
        address asset,
        uint256 amount,
        uint256 reserveAmount,
        uint256 deployedAmount,
        uint64 maturity
    );
    event EarningsFunded(uint256 indexed termId, address indexed funder, uint256 amount);
    event Redeemed(
        uint256 indexed tokenId,
        address indexed holder,
        uint256 deployedAmount,
        uint256 earnings,
        uint256 totalPaid
    );
    event DepositsPausedChanged(bool paused);

    constructor(
        address usdc_,
        address reserveTreasury_,
        address initialOwner_
    ) ERC721("Vestria Liquidity Receipt", "VLR") Ownable(initialOwner_) {
        require(usdc_ != address(0) && usdc_.code.length > 0, "invalid usdc");
        require(reserveTreasury_ != address(0) && reserveTreasury_ != usdc_ && reserveTreasury_ != address(this), "invalid reserve treasury");
        usdc = IERC20(usdc_);
        reserveTreasury = reserveTreasury_;
        pool = new VestriaLiquidityPool(address(this));
    }

    // -------------------------------------------------------------------------
    // Operator configuration
    // -------------------------------------------------------------------------

    /// @notice Create (termId == length) or update a term.
    /// @dev Once a term has active principal, its asset and duration are locked.
    function configureTerm(
        uint32 termId,
        address asset,
        uint32 duration,
        uint256 minDeposit,
        uint256 cap,
        bool active
    ) external onlyOwner {
        require(asset == address(0) || asset == address(usdc), "unsupported asset");
        require(duration > 0, "zero duration");
        require(minDeposit > 0 && cap >= minDeposit, "invalid limits");

        uint256 length = _terms.length;
        if (termId == length) {
            require(length < MAX_TERMS, "max terms");
            _terms.push(Term({asset: asset, duration: duration, minDeposit: minDeposit, cap: cap, active: active}));
        } else {
            require(termId < length, "unknown term");
            Term storage t = _terms[termId];
            if (termPrincipal[termId] > 0) {
                require(t.asset == asset && t.duration == duration, "term locked");
                require(cap >= termPrincipal[termId], "cap below outstanding");
            }
            t.asset = asset;
            t.duration = duration;
            t.minDeposit = minDeposit;
            t.cap = cap;
            t.active = active;
        }
        emit TermConfigured(termId, asset, duration, minDeposit, cap, active);
    }

    /// @notice Pause or resume new deposits. Funding and redemptions always stay open.
    function setDepositsPaused(bool paused) external onlyOwner {
        depositsPaused = paused;
        emit DepositsPausedChanged(paused);
    }

    // -------------------------------------------------------------------------
    // Customer actions
    // -------------------------------------------------------------------------

    /// @notice Deposit native BNB into a BNB term. Treasury-managed: 100% goes to the reserve treasury.
    function depositNative(uint32 termId) external payable nonReentrant returns (uint256 tokenId) {
        Term storage t = _requireActiveTerm(termId);
        require(t.asset == address(0), "not native term");
        require(msg.value >= t.minDeposit, "below minimum");
        require(termPrincipal[termId] + msg.value <= t.cap, "cap exceeded");
        tokenId = _openDeposit(termId, t, address(0), msg.value, msg.sender);
    }

    /// @notice Deposit USDC into a USDC term. 25% liquidity reserve to the treasury, 75% to the pool.
    function depositToken(uint32 termId, uint256 amount) external nonReentrant returns (uint256 tokenId) {
        Term storage t = _requireActiveTerm(termId);
        address asset = t.asset;
        require(asset == address(usdc), "not token term");
        require(amount >= t.minDeposit, "below minimum");
        require(termPrincipal[termId] + amount <= t.cap, "cap exceeded");

        IERC20 token = IERC20(asset);
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        require(token.balanceOf(address(this)) - before == amount, "unsupported token");
        tokenId = _openDeposit(termId, t, asset, amount, msg.sender);
    }

    /// @notice Redeem a matured receipt.
    /// @dev USDC: returns deployed 75% principal from the pool + funded earnings (liquidity reserve
    ///      return + any additional funded earnings).
    ///      BNB (treasury-managed): returns the funded payout, which must cover at least the full
    ///      principal (100% deposit return) + any additional funded earnings.
    function redeem(uint256 tokenId) external nonReentrant {
        Deposit storage d = _deposits[tokenId];
        require(d.status == Status.Active, "not active");
        require(ownerOf(tokenId) == msg.sender, "not holder");
        require(block.timestamp >= d.maturity, "locked");

        uint256 deployed = d.deployed;
        uint256 earnings = _pendingEarnings(d);
        bool treasuryManaged = d.asset == address(0);
        // BNB receipts are funded from the operator treasury. Never burn a receipt for less than 100%.
        if (treasuryManaged) require(earnings >= d.principal, "payout not funded");
        uint256 total = deployed + earnings;
        address asset = d.asset;

        d.status = Status.Redeemed;
        termPrincipal[d.termId] -= d.principal;
        termDeployed[d.termId] -= deployed;
        _burn(tokenId);

        if (deployed > 0) pool.withdraw(asset, deployed);
        _sendAsset(asset, msg.sender, total);
        emit Redeemed(tokenId, msg.sender, deployed, earnings, total);
    }

    // -------------------------------------------------------------------------
    // Funding (actual funded amounts only; reserve return + optional earnings, no fee)
    // -------------------------------------------------------------------------

    /// @notice Fund native BNB for a BNB term (treasury payout funding: 100% principal return + optional earnings).
    /// @dev The full amount is distributed pro-rata across the active 100% principal of the term's receipts.
    ///      Funding at least termPrincipal brings every active receipt to a 100% deposit payout.
    function fundEarningsNative(uint32 termId) external payable nonReentrant {
        require(termId < _terms.length, "unknown term");
        require(_terms[termId].asset == address(0), "not native term");
        require(msg.value > 0, "zero amount");
        uint256 shares = _fundingShares(termId);
        require(shares > 0, "no active principal");
        accEarningsPerShare[termId] += (msg.value * EPS_SCALE) / shares;
        emit EarningsFunded(termId, msg.sender, msg.value);
    }

    /// @notice Fund USDC for a USDC term (liquidity reserve return to 100% + optional additional earnings).
    /// @dev The full amount is distributed pro-rata across the deployed 75% principal of active receipts.
    ///      Funding the total 25% reserve brings every active receipt to a 100% deposit payout.
    function fundEarningsToken(uint32 termId, uint256 amount) external nonReentrant {
        require(termId < _terms.length, "unknown term");
        require(_terms[termId].asset == address(usdc), "not token term");
        require(amount > 0, "zero amount");
        uint256 shares = _fundingShares(termId);
        require(shares > 0, "no active principal");

        address asset = address(usdc);
        IERC20 token = IERC20(asset);
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        require(token.balanceOf(address(this)) - before == amount, "unsupported token");
        accEarningsPerShare[termId] += (amount * EPS_SCALE) / shares;
        emit EarningsFunded(termId, msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    function termsLength() external view returns (uint256) {
        return _terms.length;
    }

    function getTerm(uint32 termId) external view returns (Term memory) {
        require(termId < _terms.length, "unknown term");
        return _terms[termId];
    }

    function getDeposit(uint256 tokenId) external view returns (Deposit memory) {
        require(tokenId != 0 && tokenId < nextTokenId, "unknown receipt");
        return _deposits[tokenId];
    }

    /// @notice Paginated receipts for admin dashboards. `fromId` is inclusive, `count` is capped at MAX_PAGE.
    function getDeposits(uint256 fromId, uint256 count) external view returns (Deposit[] memory list) {
        require(count <= MAX_PAGE, "page too large");
        uint256 lastExclusive = nextTokenId;
        if (fromId < 1) fromId = 1;
        if (fromId >= lastExclusive) return new Deposit[](0);
        uint256 available = lastExclusive - fromId;
        if (count > available) count = available;
        list = new Deposit[](count);
        for (uint256 i = 0; i < count; i++) {
            list[i] = _deposits[fromId + i];
        }
    }

    /// @notice Funded amount accrued to an active receipt and not yet redeemed.
    /// @dev Includes the liquidity reserve return / treasury payout funding and any additional
    ///      funded earnings. For BNB receipts, pendingEarnings >= principal means the receipt can
    ///      be redeemed for at least its full deposit; additional earnings are pendingEarnings - principal.
    function pendingEarnings(uint256 tokenId) external view returns (uint256) {
        Deposit storage d = _deposits[tokenId];
        if (d.status != Status.Active) return 0;
        return _pendingEarnings(d);
    }

    /// @notice True for native BNB terms: 100% of the deposit is managed via the operator treasury.
    function isTreasuryManaged(address asset) public pure returns (bool) {
        return asset == address(0);
    }

    /// @notice Allocation preview for a deposit.
    /// @dev BNB (native): reserve = amount (100% operator treasury), deployed = 0.
    ///      USDC: reserve = 25% liquidity reserve, deployed = 75% to the pool.
    function allocation(address asset, uint256 amount) external pure returns (uint256 reserve, uint256 deployed) {
        if (asset == address(0)) return (amount, 0);
        reserve = (amount * RESERVE_BPS) / BPS;
        deployed = amount - reserve;
    }

    /// @notice Legacy USDC split helper: 25% reserve, 75% deployed. See allocation(asset, amount) for BNB.
    function split(uint256 amount) external pure returns (uint256 reserve, uint256 deployed) {
        reserve = (amount * RESERVE_BPS) / BPS;
        deployed = amount - reserve;
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    /// @dev Share base for funding distribution: USDC = deployed 75% principal; BNB = active 100% principal.
    function _fundingShares(uint32 termId) private view returns (uint256) {
        return isTreasuryManaged(_terms[termId].asset) ? termPrincipal[termId] : termDeployed[termId];
    }

    function _requireActiveTerm(uint32 termId) private view returns (Term storage) {
        require(!depositsPaused, "paused");
        require(termId < _terms.length, "unknown term");
        Term storage t = _terms[termId];
        require(t.active, "term inactive");
        return t;
    }

    function _openDeposit(
        uint32 termId,
        Term storage t,
        address asset,
        uint256 amount,
        address depositor
    ) private returns (uint256 tokenId) {
        bool treasuryManaged = isTreasuryManaged(asset);
        uint256 reserve = treasuryManaged ? amount : (amount * RESERVE_BPS) / BPS;
        uint256 deployed = treasuryManaged ? 0 : amount - reserve;
        if (!treasuryManaged) require(deployed > 0, "amount too small");
        uint256 shareBase = treasuryManaged ? amount : deployed;

        uint64 maturity = uint64(block.timestamp + uint256(t.duration));
        uint256 debt = (shareBase * accEarningsPerShare[termId]) / EPS_SCALE;
        termPrincipal[termId] += amount;
        termDeployed[termId] += deployed;

        tokenId = nextTokenId;
        nextTokenId = tokenId + 1;
        _deposits[tokenId] = Deposit({
            asset: asset,
            principal: amount,
            reserve: reserve,
            deployed: deployed,
            earningsDebt: debt,
            termId: termId,
            depositedAt: uint64(block.timestamp),
            maturity: maturity,
            status: Status.Active
        });

        if (treasuryManaged) {
            // BNB is treasury-managed: 100% goes to the operator treasury, which can manage/swap
            // the asset as needed and funds the 100% maturity payout (+ optional earnings) back.
            _sendAsset(address(0), reserveTreasury, amount);
        } else {
            if (reserve > 0) _sendAsset(asset, reserveTreasury, reserve);
            IERC20(asset).forceApprove(address(pool), deployed);
            pool.depositToken(asset, deployed);
        }
        _safeMint(depositor, tokenId);
        emit Deposited(tokenId, depositor, termId, asset, amount, reserve, deployed, maturity);
    }

    function _pendingEarnings(Deposit storage d) private view returns (uint256) {
        uint256 shareBase = isTreasuryManaged(d.asset) ? d.principal : d.deployed;
        uint256 gross = (shareBase * accEarningsPerShare[d.termId]) / EPS_SCALE;
        return gross > d.earningsDebt ? gross - d.earningsDebt : 0;
    }

    function _sendAsset(address asset, address to, uint256 amount) private {
        if (amount == 0) return;
        if (asset == address(0)) {
            (bool ok,) = payable(to).call{value: amount}("");
            require(ok, "native send failed");
        } else {
            IERC20 token = IERC20(asset);
            uint256 before = token.balanceOf(to);
            token.safeTransfer(to, amount);
            require(token.balanceOf(to) - before == amount, "unsupported token");
        }
    }

    // -------------------------------------------------------------------------
    // Soulbound receipt + on-chain metadata
    // -------------------------------------------------------------------------

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        require(_ownerOf(tokenId) == address(0) || to == address(0), "nontransferable receipt");
        return super._update(to, tokenId, auth);
    }

    function approve(address, uint256) public pure override {
        revert("nontransferable receipt");
    }

    function setApprovalForAll(address, bool) public pure override {
        revert("nontransferable receipt");
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        ownerOf(tokenId);
        Deposit memory d = _deposits[tokenId];
        string memory statusText = _statusText(d);
        string memory json = string.concat(
            '{"name":"Vestria Liquidity Receipt #',
            tokenId.toString(),
            '","description":"Non-transferable receipt for a term deposit in the Vestria Liquidity Vault. At maturity the holder receives 100% of the deposit back: USDC receipts receive the deployed 75% from the liquidity pool plus funded earnings (including the 25% liquidity reserve returned by the operator from the reserve treasury); BNB receipts are treasury-managed and receive the funded 100% principal payout from the operator treasury. Any additional earnings are distributed pro-rata from amounts actually funded by the operator. No earnings are guaranteed.","attributes":[',
            _attributes(d, statusText),
            "]}"
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function _statusText(Deposit memory d) private view returns (string memory) {
        if (d.status == Status.Redeemed) return "Redeemed";
        return block.timestamp >= d.maturity ? "Matured" : "Locked";
    }

    function _attributes(Deposit memory d, string memory statusText) private pure returns (string memory) {
        string memory part1 = string.concat(
            '{"trait_type":"Term ID","value":"',
            uint256(d.termId).toString(),
            '"},{"trait_type":"Asset","value":"',
            Strings.toHexString(uint160(d.asset), 20),
            '"},{"trait_type":"Principal (base units)","value":"',
            d.principal.toString(),
            '"'
        );
        string memory reserveLabel = isTreasuryManaged(d.asset)
            ? "Operator treasury 100% (base units)"
            : "Liquidity reserve 25% (base units)";
        string memory part2 = string.concat(
            '},{"trait_type":"',
            reserveLabel,
            '","value":"',
            d.reserve.toString(),
            '"},{"trait_type":"Deployed to pool (base units)","value":"',
            d.deployed.toString(),
            '"},{"trait_type":"Maturity (unix)","value":"',
            uint256(d.maturity).toString(),
            '"'
        );
        return string.concat(part1, part2, '},{"trait_type":"Status","value":"', statusText, '"}');
    }

    /// @dev Only the vault's own pool may return native principal. Direct BNB transfers are rejected.
    receive() external payable {
        require(msg.sender == address(pool), "explicit deposit required");
    }
}
