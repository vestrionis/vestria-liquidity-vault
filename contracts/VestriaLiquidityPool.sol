// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title Vestria Liquidity Pool
/// @notice Segregated on-chain pool for principal deployed by the Vestria Liquidity Vault.
/// @dev The pool has no owner and no arbitrary withdrawal function. Only the vault that
///      created this pool can deposit and withdraw. Native BNB is tracked under address(0).
///      Earnings are not created here: the operator funds realized earnings into the vault
///      separately, and no return is guaranteed.
contract VestriaLiquidityPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice The only address allowed to deposit into and withdraw from this pool.
    address public immutable vault;

    /// @notice Assets currently held by the pool per asset (address(0) = native BNB).
    mapping(address => uint256) public totalAssets;

    event Deposited(address indexed asset, uint256 amount);
    event Withdrawn(address indexed asset, uint256 amount);

    constructor(address vault_) {
        require(vault_ != address(0), "zero vault");
        vault = vault_;
    }

    modifier onlyVault() {
        require(msg.sender == vault, "only vault");
        _;
    }

    /// @notice Deposit native BNB from the vault.
    function depositNative() external payable onlyVault nonReentrant {
        require(msg.value > 0, "zero amount");
        totalAssets[address(0)] += msg.value;
        emit Deposited(address(0), msg.value);
    }

    /// @notice Pull an ERC-20 deposit (USDC) from the vault.
    function depositToken(address token, uint256 amount) external onlyVault nonReentrant {
        require(token != address(0) && amount > 0, "invalid deposit");
        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = t.balanceOf(address(this)) - before;
        require(received == amount, "unsupported token");
        totalAssets[token] += amount;
        emit Deposited(token, amount);
    }

    /// @notice Return principal to the vault. The vault decides how it is paid to receipt holders.
    function withdraw(address asset, uint256 amount) external onlyVault nonReentrant {
        require(amount > 0, "zero amount");
        uint256 held = totalAssets[asset];
        require(amount <= held, "insufficient pool");
        totalAssets[asset] = held - amount;
        if (asset == address(0)) {
            (bool ok,) = payable(vault).call{value: amount}("");
            require(ok, "native transfer failed");
        } else {
            IERC20 t = IERC20(asset);
            uint256 before = t.balanceOf(vault);
            t.safeTransfer(vault, amount);
            require(t.balanceOf(vault) - before == amount, "unsupported token");
        }
        emit Withdrawn(asset, amount);
    }

    receive() external payable {
        revert("use depositNative");
    }
}
