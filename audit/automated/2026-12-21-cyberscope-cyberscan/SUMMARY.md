# Cyberscan AI (Cyberscope) — automated AI analysis (21 Dec 2026)

- Provider: Cyberscope Cyberscan AI (account vestrionis / media@vestrionis.io), automated AI smart-contract scan.
- Input: verified BNB Smart Chain contracts fetched via BscScan.
- **VestriaLiquidityVault** `0xB63763a285335B1Cc087C36c95983a8dF279cd58`: **security score 100%, 0 issues** (0 Critical, 0 High, 0 Medium, 0 Low, 0 Informative). Report: `CyberscanAI-Report-VestriaLiquidityVault.pdf` (4 pages; Solc 0.8.24; 200 runs).
- **VestriaLiquidityPool** `0xdB8F2C07EfADb1748938dE777CFB007b05733acA`: **security score 88%**, 0 Critical, 0 High, 0 Low, 0 Informative, **2 Medium** — `STRICT_EQ_DEPOSIT` and `STRICT_EQ_WITHDRAW` (strict equality checks on token transfer amounts that intentionally reject fee-on-transfer tokens; documented design). Report: `CyberscanAI-Report-VestriaLiquidityPool.pdf` (6 pages).
- Live on https://vestrionis.io: badge in the security banner, facts pages `#security-reviews`, PDFs at `/badges/cyberscan-vestria-liquidity-vault.pdf` and `/badges/cyberscan-vestria-liquidity-pool.pdf`.
