# Vestria Liquidity Vault — source & security review folder

> **Vestrionis (vestrionis.io)** is an on-chain capital platform with **Reserve**, **Vector** and **Stake** strategies across Ethereum, Base and Solana, the live **Vestria Liquidity Vault** on BNB Smart Chain, and the **Vestria (VRIA)** utility token for Proof of Clarity.
>
> **Security audits and automated security reviews:** https://vestrionis.io/audits.html — four public automated reviews with primary report links: Slither (0 Critical, 0 High), Cyberscan AI by Cyberscope (Vault security score 100%, 0 issues), Dedaub Tok{In} (27/27 checks passed) and GoPlus Security (no honeypot, 0% tax).


[![Slither: 0 Critical, 0 High](audit/automated/2026-12-21-slither/badge-slither.svg)](audit/automated/2026-12-21-slither/AUTOMATED-ANALYSIS-REPORT.md) [![Cyberscan AI (Cyberscope): 0 Critical, 0 High](audit/automated/2026-12-21-cyberscope-cyberscan/badge-cyberscan.svg)](audit/automated/2026-12-21-cyberscope-cyberscan/SUMMARY.md) [![Dedaub Tok{In}: 27/27 checks passed (VRIA token)](audit/automated/2026-12-21-dedaub-tokin/badge-tokin.svg)](audit/automated/2026-12-21-dedaub-tokin/SUMMARY.md) [![GoPlus Security: no honeypot, 0% tax (VRIA token)](audit/automated/2026-12-21-goplus/badge-goplus.svg)](audit/automated/2026-12-21-goplus/SUMMARY.md)

> Automated security analyses of the source-verified contracts (commit `7e44de5`, 21 Dec 2026) and the Vestria (VRIA) token.


Public source mirror of the **Vestria Liquidity Vault** contracts on BNB Smart Chain (chain ID 56), published for independent automated security review and transparency.

## Live deployment (verified on BscScan, Exact Match)

| Contract | Address |
| --- | --- |
| `VestriaLiquidityVault` | `0xB63763a285335B1Cc087C36c95983a8dF279cd58` |
| `VestriaLiquidityPool` (created by the vault) | `0xdB8F2C07EfADb1748938dE777CFB007b05733acA` |
| USDC (BEP-20) | `0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d` |

- Live customer app: https://vestrionis.io/vault/
- Source verification: BscScan Exact Match (Solc 0.8.24, optimizer 200 runs, evmVersion cancun) for both contracts; Sourcify match.
- Operator / owner wallet: `0x0EF9a40C6561ad47425938De05391f17c69A400F` (single EOA, no multisig).

## What the product does

- Fixed-term BNB or USDC deposits with terms of 3, 6, 12 or 24 months. Minimum deposit: 5 BNB or 2,500 USDC.
- Every deposit mints a **soulbound (non-transferable) receipt NFT** (`Vestria Liquidity Receipt`, symbol `VLR`) to the depositor. The lock starts immediately; there is no early exit or cancellation.
- At maturity the holder redeems 100% of the deposit:
  - **USDC deposits:** 25% is kept as liquidity reserve in the operator reserve treasury, 75% is deployed to the segregated `VestriaLiquidityPool`. The operator funds the reserve return into the vault (pro-rata over deployed principal) so active receipts redeem 100% at maturity.
  - **BNB deposits:** 100% is managed via the operator treasury (reserve treasury). The operator funds the 100% payout into the vault (pro-rata over principal); `redeem` reverts with `payout not funded` until `pendingEarnings >= principal`.
- Additional earnings are optional, funded by the operator from realized results, distributed pro-rata, and **not guaranteed**. There is no protocol fee.
- The owner can configure terms, pause **new deposits** (`setDepositsPaused`) and set the reserve treasury via two-step ownership. Pausing never blocks funding or redemptions; the owner has no function to withdraw pool principal or funded payout balances.

## Scope for security review

In scope (deployed production contracts):

- `contracts/VestriaLiquidityVault.sol`
- `contracts/VestriaLiquidityPool.sol`

Out of scope / test-only: `contracts/mocks/MockUSDC.sol`, `contracts/mocks/ReentrantReceiver.sol`, frontend, admin scripts, deployment keys and off-chain operations. See `docs/AUDIT-SCOPE.md` for the detailed scope, trust assumptions and known limitations.

## Tests & automated analysis

- `npx hardhat test` — 15 passing tests (see `test/VestriaLiquidityVault.test.cjs`).
- Self-run Slither 0.11.6 static analysis (21 Dec 2026): 0 Critical, 0 High; 5 Medium (`incorrect-equality` fee-on-transfer guards — intentional), 2 Low (`timestamp` maturity checks — expected), 2 Informational (`low-level-calls` native transfers — intentional). Report and triage: `audit/automated/2026-12-21-slither/AUTOMATED-ANALYSIS-REPORT.md`.
- **Cyberscan AI (Cyberscope) automated AI analysis** (21 Dec 2026): VestriaLiquidityVault — security score 100%, 0 issues (0 Critical, 0 High, 0 Medium, 0 Low, 0 Informative); VestriaLiquidityPool — 0 Critical, 0 High, 2 Medium (`STRICT_EQ_DEPOSIT`, `STRICT_EQ_WITHDRAW`: strict equality checks on token transfer amounts that intentionally reject fee-on-transfer tokens — documented design), security score 88%. Reports: `audit/automated/2026-12-21-cyberscope-cyberscan/`.
- **Dedaub Tok{In} automated token scan — Vestria (VRIA) on BNB Smart Chain** (token-level bytecode scan, not the vault contracts): 27 of 27 checks passed, 0 flags; source available, owner renounced, 0% buy/sell tax. Public report: https://tokin.dedaub.com/scan/binance/0x2abe412185365e04ba3998c894fc616ee58e8b89 — summary: `audit/automated/2026-12-21-dedaub-tokin/`.

- **GoPlus Security automated token risk scan — Vestria (VRIA) on BNB Smart Chain** (token-level, not the vault contracts): no honeypot, 0% buy/sell/transfer tax, open source, not mintable, no proxy, no blacklist/pausable, hidden owner = no, external call = no. Public API result: https://api.gopluslabs.io/api/v1/token_security/56?contract_addresses=0x2abe412185365e04ba3998c894fc616ee58e8b89 — summary: `audit/automated/2026-12-21-goplus/`.

## Important disclaimers

- This repository is provided for transparency and independent review. It is **not** a manual security audit, certification or financial advice.
- Automated analyses (static analysis, AI-assisted reviews) detect known vulnerability patterns and do not replace a manual audit.
- Additional earnings are not guaranteed. Only deposit funds you do not need before maturity.

## Repository layout

```
contracts/            Solidity sources (scope: VestriaLiquidityVault.sol, VestriaLiquidityPool.sol)
test/                 Hardhat test suite
docs/AUDIT-SCOPE.md   Detailed audit scope and trust assumptions
audit/automated/      Self-run Slither report, JSON output, checklist, tests and triage
hardhat.config.cjs    Compiler settings (solc 0.8.24, optimizer 200 runs, evmVersion cancun)
deployments/56.json   Mainnet deployment record
```
