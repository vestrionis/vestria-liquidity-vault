# Audit Scope — Vestria Liquidity Vault v4.0

## Contracts in scope

- `contracts/VestriaLiquidityVault.sol`
- `contracts/VestriaLiquidityPool.sol`

External dependencies: OpenZeppelin Contracts 5.6.1 (`ERC721`, `IERC20`, `SafeERC20`, `Ownable`, `Ownable2Step`, `ReentrancyGuard`, `Strings`, `Base64`). Solidity 0.8.24, optimizer 200 runs, EVM target `cancun`.

Out of scope: frontend/admin dashboard, deployment scripts, mocks, the Vestria token contracts, Vestrionis platform deposit gateways.

## Parameters (pinned)

- `BPS = 10000`; `RESERVE_BPS = 2500` (USDC terms: 25% liquidity reserve to the operator reserve treasury; 75% to the pool).
- BNB (native, `address(0)`) terms are **treasury-managed**: 100% of each deposit goes to `reserveTreasury`; the pool holds no BNB.
- `MAX_TERMS = 16`; `MAX_PAGE = 100` for `getDeposits`.
- Constructor immutables: `usdc`, `reserveTreasury`, `pool` (created in constructor).
- Deploy-script defaults: minimum deposit 5 BNB / 2,500 USDC; caps 500 BNB / 250,000 USDC; owner = reserve treasury = operator wallet `0x0EF9…400F`.
- No activation window, no refund, no protocol fee, no upgrade path, no rescue function.

## Product mechanics

1. **Deposit** for an active term: `amount >= minDeposit`, `termPrincipal[termId] + amount <= cap`. Lock starts immediately: `maturity = depositedAt + duration`. Soulbound receipt NFT minted.
   - **USDC:** `reserve = amount * 2500 / 10000` sent to `reserveTreasury`; `deployed = amount - reserve` forwarded to the pool. Receipt: `principal`, `reserve`, `deployed`.
   - **BNB:** `reserve = amount` sent to `reserveTreasury`; `deployed = 0`. Receipt: `principal`, `reserve = principal`, `deployed = 0`. `termDeployed` stays unchanged.
2. **Funding** (anyone, usually the operator from the treasury / actual revenue): the full gross amount increases `accEarningsPerShare[termId]` by `amount * 1e18 / shares`. Shares = `termDeployed[termId]` for USDC terms and `termPrincipal[termId]` for BNB terms (`_fundingShares`). Funding reverts with `"no active principal"` when shares == 0. No fee is deducted.
3. Receipts store `earningsDebt = shareBase * accEarningsPerShare[termId] / 1e18` at deposit (`shareBase` = `deployed` for USDC, `principal` for BNB), so they never earn on earlier funding.
4. **Redemption** after maturity by the holder; NFT burned; `termPrincipal` decremented by `principal`, `termDeployed` by `deployed`.
   - **USDC:** payout = `deployed + pendingEarnings`, where `pendingEarnings = deployed * acc / 1e18 - earningsDebt`. `deployed` is withdrawn from the pool; `pendingEarnings` (liquidity reserve return + additional earnings) is paid from the vault balance.
   - **BNB:** payout = `pendingEarnings = principal * acc / 1e18 - earningsDebt`; requires `pendingEarnings >= principal` (`"payout not funded"`), so a BNB receipt cannot be burned for less than 100% of its principal. Paid from the vault balance (funded by the operator); the pool is not involved.
5. The 25% USDC liquidity reserve is sent to the operator treasury at deposit and is returned to active receipts by the operator via `fundEarningsToken` (pro-rata over deployed 75% principal), bringing each receipt to ~100% of its deposit (plus any extra funded earnings, minus wei-level rounding dust). For BNB, the operator funds the 100% principal payout (plus optional extra earnings) back into the vault via `fundEarningsNative`.

## Key invariants to review

1. **Deposit conservation:** `reserve + deployed == principal` for every receipt. USDC: vault receives `principal`, sends `reserve` to `reserveTreasury` and `deployed` to the pool, retains zero. BNB: vault receives `principal`, sends `principal` to `reserveTreasury`, retains zero; `deployed == 0`.
2. **Accounting:** vault balance (native/token) ≥ sum of unpaid funded amounts (+ rounding dust). `pool.totalAssets[asset]` ≥ sum of `deployed` of active receipts of that asset and decreases only on `redeem` by exactly `deployed` (USDC only in practice).
3. **Caps & terms:** `termPrincipal[termId]` equals sum of active principals; never exceeds `cap`. `termDeployed[termId]` equals sum of active `deployed`. Asset and duration of a term are locked while `termPrincipal > 0`.
4. **Funding:** `pendingEarnings = shareBase * accEPS / 1e18 - earningsDebt` (non-negative, shareBase = deployed for USDC / principal for BNB). Sum of pending earnings across receipts ≤ funded amounts. Funding reverts when shares == 0, amount is zero, or asset type mismatches. Funding at least `termPrincipal` on a BNB term guarantees every active BNB receipt has `pendingEarnings >= principal` (accEPS delta ≥ 1e18).
5. **Redemption:** only holder, only after `maturity`; state set to Redeemed, counters decremented and receipt burned before pool.withdraw and payout; BNB requires `earnings >= principal`; double redemption reverts.
6. **Access control:** owner can only `configureTerm`, `setDepositsPaused`, and transfer ownership (two-step). Owner cannot move pool principal or funded payouts, cannot change `reserveTreasury`/`RESERVE_BPS`/`usdc`/`pool`. Pool only accepts calls from the vault; `withdraw` always sends to the vault.
7. **Receipts:** soulbound (`_update` restriction, `approve`/`setApprovalForAll` revert); `tokenURI` returns on-chain JSON with principal, reserve label (`Operator treasury 100%` for BNB / `Liquidity reserve 25%` for USDC), deployed-to-pool amount, maturity and status.
8. **Reentrancy:** all fund-moving functions guarded; state changes precede external calls.

## Known design properties (not bugs)

- No early exit: funds are locked from deposit until maturity; there is no activation/refund fallback.
- **USDC:** the 25% liquidity reserve is sent to the operator reserve treasury at deposit and is not held for holders on-chain. The operator is expected to fund it back as the reserve return so receipts reach 100% at maturity; on-chain, `redeem` always pays the deployed 75% plus whatever funded amounts exist. If the operator funds the reserve first, any additional funding is extra earnings. If the reserve is not fully funded, `pendingEarnings < reserve` and the customer UI shows the payout as being prepared; direct contract redemption would pay deployed 75% + partial funded amounts.
- **BNB:** 100% of each deposit is held and managed by the operator treasury (the asset may be swapped and swapped back as needed). The payout must be funded back into the vault before redemption; until then BNB `redeem` reverts with `"payout not funded"` and the receipt remains active.
- Additional earnings depend entirely on amounts actually funded; no rate is coded or guaranteed. Nothing prevents someone other than the operator from funding a term (anyone may call `fundEarnings*`).
- `VestriaLiquidityPool` is a segregated custody pool for deployed USDC principal, not a DEX liquidity position or yield strategy. Its generic native/token interfaces remain, but the vault only uses `depositToken`/`withdraw` for USDC.
- Rounding dust from pro-rata divisions stays in the vault.
- Direct transfers of BNB or tokens to the vault/pool outside defined functions are rejected or uncredited.
- `_safeMint` requires contract recipients to implement `IERC721Receiver`.
- `split(amount)` is a legacy USDC 25/75 preview helper; use `allocation(asset, amount)` and `isTreasuryManaged(asset)` for asset-aware previews.

## Test suite

`npm test` — 15 Hardhat tests: deployment/immutables/allocation helpers, constructor validation, term configuration/locks, MAX_TERMS, BNB deposit (100% treasury, treasury-managed receipt, immediate lock, metadata, 5 BNB minimum), USDC deposit (25/75 split, 2,500 USDC minimum), treasury-managed BNB payouts (100% principal + extra pro-rata, late-deposit exclusion, redemption), operator returning the 25% USDC reserve → 100% payout, USDC additional earnings & redemption, owner limitations, BNB “payout not funded” guard, two-step ownership, `getDeposits` pagination, `split()`/`allocation()` rounding, reentrancy on native redemption.
