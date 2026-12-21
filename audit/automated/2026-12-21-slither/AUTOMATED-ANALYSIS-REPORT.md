# Automated Static Analysis Report — Vestria Liquidity Vault

**Type:** Automated static analysis (Slither) + local test-suite run
**Date:** 21 December 2026
**Status:** Self-run, automated only. **This is not a manual security audit or a certification.** It covers known vulnerability patterns and does not replace an independent human review.

---

## 1. Scope

| Item | Value |
| --- | --- |
| Network | BNB Smart Chain Mainnet (chain ID 56) |
| `VestriaLiquidityVault` (deployed) | `0xB63763a285335B1Cc087C36c95983a8dF279cd58` |
| `VestriaLiquidityPool` (deployed) | `0xdB8F2C07EfADb1748938dE777CFB007b05733acA` |
| Source files in scope | `contracts/VestriaLiquidityVault.sol`, `contracts/VestriaLiquidityPool.sol` |
| SHA-256 `VestriaLiquidityVault.sol` | `48102664fcd40ff6d4b54ba44a65b3c74da2bcffb7ab606219ea02eaeb3062f3` |
| SHA-256 `VestriaLiquidityPool.sol` | `75e98dd218767ac94bc59cd211071a7b51d8fd533eb5deaa638e458bc1edaa95` |
| Compiler | solc 0.8.24 (`e11b9ed9`), optimizer enabled (200 runs), evmVersion `cancun` |
| Dependencies | OpenZeppelin Contracts (`node_modules`, not analyzed as scope) |
| Language / code size | Solidity, ~399 rough nSLOC in scope (Vault ~346, Pool ~53) |
| Source verification | BscScan Exact Match + Sourcify for both contracts (see project README) |

**Excluded from scope:** `contracts/mocks/MockUSDC.sol` and `contracts/mocks/ReentrantReceiver.sol` (test-only; not deployed), OpenZeppelin library code, frontend, operator scripts, deployment keys and off-chain operations.

## 2. Tools & commands

| Tool | Version | Command |
| --- | --- | --- |
| Slither (Trail of Bits) | 0.11.6 | `slither . --compile-force-framework hardhat --exclude-dependencies --filter-paths "contracts/mocks" --json slither-report.json` |
| Slither checklist | 0.11.6 | `slither . --compile-force-framework hardhat --exclude-dependencies --filter-paths "contracts/mocks" --checklist` |
| Hardhat tests | local suite | `npx hardhat test` → **15 passing** (see `test-output.txt`) |

Artifacts in this folder: `slither-report.json` (machine-readable), `slither-checklist.md` (Slither checklist), `slither-output.txt` (text output), `test-output.txt` (unit test run).

## 3. Summary of Slither results

| Severity | Count | Notes |
| --- | --- | --- |
| Critical | 0 | — |
| High | 0 | — |
| Medium | 5 | All `incorrect-equality` (deliberate balance-delta checks) |
| Low | 2 | `timestamp` usage for maturity comparisons |
| Informational | 2 | `low-level-calls` (native BNB transfers) |

The full-project run also analyzed the two mock contracts and reported one additional Medium (`reentrancy-no-eth` inside the intentional attacker mock `ReentrantReceiver.receive()`) and two informational items (mock interface inheritance / compiler pragma spread). These are test-only files and are not part of the deployed system.

## 4. Finding-by-finding triage

### 4.1 Medium — `incorrect-equality` (5 findings)

| # | Location | Slither description | Assessment |
| --- | --- | --- | --- |
| M1 | `VestriaLiquidityPool.depositToken` L50 | `require(received == amount, "unsupported token")` | **Intentional design.** Balance-delta equality rejects fee-on-transfer / rebasing / non-standard tokens. The vault only accepts the configured BSC USDC. Reverting on mismatch is the desired behavior. |
| M2 | `VestriaLiquidityVault.fundEarningsToken` L280 | `require(token.balanceOf(this) - before == amount, "unsupported token")` | **Intentional design.** Same exact-transfer guard for operator funding. A deviating token is rejected instead of mis-accounted. |
| M3 | `VestriaLiquidityVault.depositToken` L216 | `require(token.balanceOf(this) - before == amount, "unsupported token")` | **Intentional design.** Prevents underfunded receipts if a token takes a transfer fee; the deposit reverts. |
| M4 | `VestriaLiquidityPool.withdraw` L68 | `require(t.balanceOf(vault) - before == amount, "unsupported token")` | **Intentional design.** Internal vault↔pool accounting; exact transfer required. |
| M5 | `VestriaLiquidityVault._sendAsset` L424 | `require(token.balanceOf(to) - before == amount, "unsupported token")` | **Intentional design.** Ensures the holder receives the exact payout amount; non-standard tokens revert rather than short-pay. |

**Why Slither flags it:** comparing token balances with `==` is often risky when a token can change balances unexpectedly. Here the comparison is guarded by a `before` snapshot taken immediately around the transfer, so the strict equality implements an allow-list by behavior (only standard, non-fee tokens can complete). **No code change required.**

### 4.2 Low — `timestamp` (2 findings)

| # | Location | Slither description | Assessment |
| --- | --- | --- | --- |
| L1 | `VestriaLiquidityVault.redeem` L227–L235 | `block.timestamp >= d.maturity` used for lock/payout gating | **Expected.** Maturity is enforced with block timestamps; this is the standard and intended time-lock mechanism for terms of 3–24 months. Validator drift of a few seconds is immaterial to the product. |
| L2 | `VestriaLiquidityVault._statusText` L461 | `block.timestamp >= d.maturity` in token metadata | **Expected, view-only.** Only affects the "Locked/Matured" trait text in the NFT metadata; no state or funds impact. |

### 4.3 Informational — `low-level-calls` (2 findings)

| # | Location | Slither description | Assessment |
| --- | --- | --- | --- |
| I1 | `VestriaLiquidityPool.withdraw` L62 | `address(vault).call{value: amount}("")` | **Intentional.** Native BNB return to the vault; `onlyVault`, `nonReentrant`, state (`totalAssets`) updated before the call, success checked. |
| I2 | `VestriaLiquidityVault._sendAsset` L418 | `address(to).call{value: amount}("")` | **Intentional.** Native BNB payout to the receipt holder; reached from `redeem` after state changes (`status = Redeemed`, counters updated, position burned) under `nonReentrant`, success checked. Reentrancy is also covered by the test suite ("blocks reentrancy on native redemption and pays only once"). |

## 5. Test suite evidence

`npx hardhat test` → **15 passing**, including USDC 25/75 split and receipt mint, BNB treasury-managed funding and payout, 25% reserve return via funding, additional funded earnings, no owner path to withdraw pool principal or funded payouts, BNB redemption blocked until 100% payout is funded, two-step ownership, paginated receipts, 25/75 split rounding, and reentrancy protection on native redemption.

## 6. Observations outside Slither's scope (not findings, for context)

- **Centralisation / trust:** the vault owner (`0x0EF9a40C6561ad47425938De05391f17c69A400F`, a single EOA without multisig) can configure terms, pause new deposits and set the reserve treasury. Pausing never blocks funding or redemptions; the owner has no function to withdraw pool principal or funded payout balances (see test suite). Moving ownership to a multisig/timelock after launch is recommended as an operational hardening step.
- **Operator funding:** at maturity, 100% deposit return is only possible once the operator has funded the reserve return (USDC) or the 100% treasury payout (BNB) via the funding functions. BNB redemptions explicitly revert with `payout not funded` if `pendingEarnings < principal`.
- **Token assumptions:** only BSC USDC (`0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d`) and native BNB are supported by the deployed configuration.

## 7. Limitations & disclaimer

- This report is the output of an automated static analyzer plus the project's own unit tests. It is **not** a manual audit, **not** a formal verification, and **not** a certification or endorsement by Trail of Bits, Cyfrin or any other firm.
- Slither detects known patterns; it cannot prove absence of logic, economic or economic-design bugs. It does not review the frontend, deployment scripts, operator procedures, key management or legal/compliance matters.
- The report describes the source files at the hashes above on 21 December 2026 and does not guarantee future changes or deployed-state behavior.

## 8. Reproduce

```powershell
# Python env with slither-analyzer 0.11.6 and solc-select (0.8.24) in PATH
npx hardhat compile
slither . --compile-force-framework hardhat --exclude-dependencies --filter-paths "contracts/mocks" --json audit/automated/2026-12-21-slither/slither-report.json
slither . --compile-force-framework hardhat --exclude-dependencies --filter-paths "contracts/mocks" --checklist > audit/automated/2026-12-21-slither/slither-checklist.md
npx hardhat test
```
