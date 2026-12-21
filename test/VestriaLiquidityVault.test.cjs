const { expect } = require("chai");
const { ethers, network } = require("hardhat");

const DAY = 24 * 60 * 60;
const ZERO = ethers.ZeroAddress;
const BPS = 10000n;
const RESERVE_BPS = 2500n;
const MIN_BNB = ethers.parseEther("5");
const MIN_USDC = ethers.parseEther("2500");

async function increaseTime(seconds) {
  await network.provider.send("evm_increaseTime", [Number(seconds)]);
  await network.provider.send("evm_mine");
}

async function deployFixture() {
  const [deployer, owner, reserve, alice, bob, carol, newOwner] = await ethers.getSigners();

  const MockUSDC = await ethers.getContractFactory("MockUSDC");
  const usdc = await MockUSDC.deploy();
  await usdc.waitForDeployment();
  const usdcAddress = await usdc.getAddress();

  const Vault = await ethers.getContractFactory("VestriaLiquidityVault");
  const vault = await Vault.deploy(usdcAddress, reserve.address, owner.address);
  await vault.waitForDeployment();
  const vaultAddress = await vault.getAddress();

  const poolAddress = await vault.pool();
  const pool = await ethers.getContractAt("VestriaLiquidityPool", poolAddress);

  // Terms: 0 = BNB 3 months, 1 = BNB 12 months, 2 = USDC 6 months, 3 = USDC 24 months.
  // Production minimums: 5 BNB / 2,500 USDC.
  await vault.connect(owner).configureTerm(0, ZERO, 90 * DAY, MIN_BNB, ethers.parseEther("500"), true);
  await vault.connect(owner).configureTerm(1, ZERO, 365 * DAY, MIN_BNB, ethers.parseEther("500"), true);
  await vault.connect(owner).configureTerm(2, usdcAddress, 180 * DAY, MIN_USDC, ethers.parseEther("250000"), true);
  await vault.connect(owner).configureTerm(3, usdcAddress, 730 * DAY, MIN_USDC, ethers.parseEther("250000"), true);

  return { deployer, owner, reserve, alice, bob, carol, newOwner, usdc, usdcAddress, vault, vaultAddress, pool, poolAddress };
}

async function fundUsdc(usdc, to, amount) {
  await usdc.mint(to.address, amount);
}

function decodeTokenUri(uri) {
  expect(uri.startsWith("data:application/json;base64,")).to.equal(true);
  return JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString("utf8"));
}

describe("VestriaLiquidityVault", function () {
  it("deploys its own pool and pins immutable configuration", async () => {
    const { owner, reserve, usdcAddress, vault, vaultAddress, pool } = await deployFixture();

    expect(await vault.usdc()).to.equal(usdcAddress);
    expect(await vault.reserveTreasury()).to.equal(reserve.address);
    expect(await vault.owner()).to.equal(owner.address);
    expect(await vault.BPS()).to.equal(BPS);
    expect(await vault.RESERVE_BPS()).to.equal(RESERVE_BPS);
    expect(await vault.MAX_TERMS()).to.equal(16n);
    expect(await vault.MAX_PAGE()).to.equal(100n);
    expect(await vault.nextTokenId()).to.equal(1n);
    expect(await vault.termsLength()).to.equal(4n);
    expect(await vault.depositsPaused()).to.equal(false);
    expect(await pool.vault()).to.equal(vaultAddress);
    expect(await vault.pool()).to.not.equal(ZERO);
    expect(await vaultAddress).to.not.equal(ZERO);

    // BNB is treasury-managed (100%); USDC keeps the 25/75 split.
    expect(await vault.isTreasuryManaged(ZERO)).to.equal(true);
    expect(await vault.isTreasuryManaged(usdcAddress)).to.equal(false);
    const [bnbReserve, bnbDeployed] = await vault.allocation(ZERO, ethers.parseEther("8"));
    expect(bnbReserve).to.equal(ethers.parseEther("8"));
    expect(bnbDeployed).to.equal(0n);
    const [usdcReserve, usdcDeployed] = await vault.allocation(usdcAddress, ethers.parseEther("4000"));
    expect(usdcReserve).to.equal(ethers.parseEther("1000"));
    expect(usdcDeployed).to.equal(ethers.parseEther("3000"));

    const [reservePart, deployedPart] = await vault.split(ethers.parseEther("1"));
    expect(reservePart).to.equal(ethers.parseEther("0.25"));
    expect(deployedPart).to.equal(ethers.parseEther("0.75"));
  });

  it("rejects invalid constructor arguments", async () => {
    const { owner, reserve, alice, usdcAddress, vault } = await deployFixture();
    const Vault = await ethers.getContractFactory("VestriaLiquidityVault");

    await expect(Vault.deploy(ZERO, reserve.address, owner.address)).to.be.revertedWith("invalid usdc");
    await expect(Vault.deploy(alice.address, reserve.address, owner.address)).to.be.revertedWith("invalid usdc");
    await expect(Vault.deploy(usdcAddress, ZERO, owner.address)).to.be.revertedWith("invalid reserve treasury");
    await expect(Vault.deploy(usdcAddress, usdcAddress, owner.address)).to.be.revertedWith("invalid reserve treasury");
    await expect(Vault.deploy(usdcAddress, reserve.address, ZERO)).to.be.reverted;
    expect(await vault.reserveTreasury()).to.equal(reserve.address);
  });

  it("lets only the owner configure terms and locks asset/duration once principal exists", async () => {
    const { owner, alice, vault, usdcAddress } = await deployFixture();

    await expect(vault.connect(alice).configureTerm(4, ZERO, DAY, 1n, 100n, true)).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    await expect(vault.connect(owner).configureTerm(4, alice.address, DAY, 1n, 100n, true)).to.be.revertedWith("unsupported asset");
    await expect(vault.connect(owner).configureTerm(4, ZERO, 0, 1n, 100n, true)).to.be.revertedWith("zero duration");
    await expect(vault.connect(owner).configureTerm(4, ZERO, DAY, 0, 100n, true)).to.be.revertedWith("invalid limits");
    await expect(vault.connect(owner).configureTerm(4, ZERO, DAY, 100n, 99n, true)).to.be.revertedWith("invalid limits");
    await expect(vault.connect(owner).configureTerm(9, ZERO, DAY, 1n, 100n, true)).to.be.revertedWith("unknown term");

    const term = await vault.getTerm(0);
    expect(term.asset).to.equal(ZERO);
    expect(term.duration).to.equal(90 * DAY);
    expect(term.minDeposit).to.equal(MIN_BNB);
    expect(term.cap).to.equal(ethers.parseEther("500"));
    expect(term.active).to.equal(true);

    await vault.connect(alice).depositNative(0, { value: ethers.parseEther("10") });

    await expect(vault.connect(owner).configureTerm(0, usdcAddress, 90 * DAY, MIN_BNB, ethers.parseEther("500"), true)).to.be.revertedWith("term locked");
    await expect(vault.connect(owner).configureTerm(0, ZERO, 91 * DAY, MIN_BNB, ethers.parseEther("500"), true)).to.be.revertedWith("term locked");
    await expect(vault.connect(owner).configureTerm(0, ZERO, 90 * DAY, MIN_BNB, ethers.parseEther("9"), true)).to.be.revertedWith("cap below outstanding");

    await vault.connect(owner).configureTerm(0, ZERO, 90 * DAY, ethers.parseEther("6"), ethers.parseEther("500"), false);
    const updated = await vault.getTerm(0);
    expect(updated.minDeposit).to.equal(ethers.parseEther("6"));
    expect(updated.active).to.equal(false);
    await expect(vault.connect(alice).depositNative(0, { value: ethers.parseEther("10") })).to.be.revertedWith("term inactive");
  });

  it("caps the number of terms at MAX_TERMS", async () => {
    const { owner, vault } = await deployFixture();
    for (let i = 4; i < 16; i++) {
      await vault.connect(owner).configureTerm(i, ZERO, DAY, 1n, 100n, true);
    }
    expect(await vault.termsLength()).to.equal(16n);
    await expect(vault.connect(owner).configureTerm(16, ZERO, DAY, 1n, 100n, true)).to.be.revertedWith("max terms");
  });

  it("accepts BNB deposits: 100% to the operator treasury, lock starts at deposit, treasury-managed receipt", async () => {
    const { owner, reserve, alice, bob, vault, vaultAddress, pool, poolAddress } = await deployFixture();
    const amount = ethers.parseEther("10");

    const beforeVault = await ethers.provider.getBalance(vaultAddress);
    const beforePool = await ethers.provider.getBalance(poolAddress);
    const beforeReserve = await ethers.provider.getBalance(reserve.address);
    const tx = await vault.connect(alice).depositNative(0, { value: amount });
    const receipt = await tx.wait();
    const block = await ethers.provider.getBlock(receipt.blockNumber);
    const maturity = BigInt(block.timestamp) + BigInt(90 * DAY);

    // Reserve = 100% (operator treasury), deployed = 0 (no BNB in the pool).
    await expect(tx).to.emit(vault, "Deposited").withArgs(1n, alice.address, 0n, ZERO, amount, amount, 0n, maturity);

    expect(await vault.ownerOf(1)).to.equal(alice.address);
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(beforeVault);
    expect(await ethers.provider.getBalance(poolAddress)).to.equal(beforePool);
    expect(await ethers.provider.getBalance(reserve.address)).to.equal(beforeReserve + amount);
    expect(await pool.totalAssets(ZERO)).to.equal(0n);
    expect(await vault.termPrincipal(0)).to.equal(amount);
    expect(await vault.termDeployed(0)).to.equal(0n);
    expect(await vault.nextTokenId()).to.equal(2n);

    const d = await vault.getDeposit(1);
    expect(d.asset).to.equal(ZERO);
    expect(d.principal).to.equal(amount);
    expect(d.reserve).to.equal(amount);
    expect(d.deployed).to.equal(0n);
    expect(d.earningsDebt).to.equal(0n);
    expect(d.termId).to.equal(0n);
    expect(d.depositedAt).to.equal(BigInt(block.timestamp));
    expect(d.maturity).to.equal(maturity);
    expect(d.status).to.equal(0n); // Active
    expect(await vault.pendingEarnings(1)).to.equal(0n);

    // Invalid deposits are rejected, including below the production minimum of 5 BNB.
    await expect(vault.connect(alice).depositNative(0, { value: ethers.parseEther("4.99") })).to.be.revertedWith("below minimum");
    await expect(vault.connect(alice).depositNative(9, { value: amount })).to.be.revertedWith("unknown term");
    await expect(vault.connect(alice).depositNative(2, { value: amount })).to.be.revertedWith("not native term");
    await expect(vault.connect(alice).depositNative(0, { value: ethers.parseEther("500") })).to.be.revertedWith("cap exceeded");

    // Pausing blocks new deposits, not existing receipts.
    await vault.connect(owner).setDepositsPaused(true);
    await expect(vault.connect(alice).depositNative(0, { value: amount })).to.be.revertedWith("paused");
    await vault.connect(owner).setDepositsPaused(false);

    // Direct transfers are rejected.
    await expect(alice.sendTransaction({ to: vaultAddress, value: 1n })).to.be.revertedWith("explicit deposit required");
    await expect(alice.sendTransaction({ to: poolAddress, value: 1n })).to.be.revertedWith("use depositNative");

    // Receipts are non-transferable.
    await expect(vault.connect(alice).approve(bob.address, 1)).to.be.revertedWith("nontransferable receipt");
    await expect(vault.connect(alice).setApprovalForAll(bob.address, true)).to.be.revertedWith("nontransferable receipt");
    await expect(vault.connect(alice).transferFrom(alice.address, bob.address, 1)).to.be.revertedWith("nontransferable receipt");

    // On-chain metadata.
    const json = decodeTokenUri(await vault.tokenURI(1));
    expect(json.name).to.equal("Vestria Liquidity Receipt #1");
    expect(json.description).to.include("100%");
    expect(json.description).to.include("No earnings are guaranteed");
    const attrs = Object.fromEntries(json.attributes.map((a) => [a.trait_type, a.value]));
    expect(attrs["Principal (base units)"]).to.equal(amount.toString());
    expect(attrs["Operator treasury 100% (base units)"]).to.equal(amount.toString());
    expect(attrs["Deployed to pool (base units)"]).to.equal("0");
    expect(attrs["Term ID"]).to.equal("0");
    expect(attrs.Asset).to.equal(ZERO.toLowerCase());
    expect(attrs["Maturity (unix)"]).to.equal(maturity.toString());
    expect(attrs.Status).to.equal("Locked");

    await increaseTime(90 * DAY);
    const maturedJson = decodeTokenUri(await vault.tokenURI(1));
    expect(Object.fromEntries(maturedJson.attributes.map((a) => [a.trait_type, a.value])).Status).to.equal("Matured");
  });

  it("handles USDC deposits: 25% liquidity reserve to treasury, 75% to pool, receipt mint", async () => {
    const { reserve, alice, vault, vaultAddress, pool, usdc, usdcAddress } = await deployFixture();
    const amount = ethers.parseEther("10000");
    const reservePart = ethers.parseEther("2500");
    const deployedPart = ethers.parseEther("7500");
    await fundUsdc(usdc, alice, amount);

    await expect(vault.connect(alice).depositToken(2, amount)).to.be.revertedWithCustomError(usdc, "ERC20InsufficientAllowance");
    await expect(vault.connect(alice).depositToken(0, amount)).to.be.revertedWith("not token term");
    await expect(vault.connect(alice).depositToken(2, ethers.parseEther("2499"))).to.be.revertedWith("below minimum");

    await usdc.connect(alice).approve(vaultAddress, amount);
    const tx = await vault.connect(alice).depositToken(2, amount);
    const receipt = await tx.wait();
    const block = await ethers.provider.getBlock(receipt.blockNumber);
    const maturity = BigInt(block.timestamp) + BigInt(180 * DAY);
    await expect(tx).to.emit(vault, "Deposited").withArgs(1n, alice.address, 2n, usdcAddress, amount, reservePart, deployedPart, maturity);

    expect(await usdc.balanceOf(vaultAddress)).to.equal(0n);
    expect(await usdc.balanceOf(reserve.address)).to.equal(reservePart);
    expect(await usdc.balanceOf(await pool.getAddress())).to.equal(deployedPart);
    expect(await usdc.allowance(alice.address, vaultAddress)).to.equal(0n);
    expect(await usdc.allowance(vaultAddress, await pool.getAddress())).to.equal(0n);
    expect(await pool.totalAssets(usdcAddress)).to.equal(deployedPart);
    expect(await vault.termPrincipal(2)).to.equal(amount);
    expect(await vault.termDeployed(2)).to.equal(deployedPart);
    expect(await vault.ownerOf(1)).to.equal(alice.address);

    const d = await vault.getDeposit(1);
    expect(d.asset).to.equal(usdcAddress);
    expect(d.principal).to.equal(amount);
    expect(d.reserve).to.equal(reservePart);
    expect(d.deployed).to.equal(deployedPart);
    expect(d.maturity).to.equal(maturity);

    const json = decodeTokenUri(await vault.tokenURI(1));
    const attrs = Object.fromEntries(json.attributes.map((a) => [a.trait_type, a.value]));
    expect(attrs["Liquidity reserve 25% (base units)"]).to.equal(reservePart.toString());
    expect(attrs["Deployed to pool (base units)"]).to.equal(deployedPart.toString());
  });

  it("handles treasury-managed BNB payouts: 100% principal + extra funded pro rata; late deposits miss earlier funding", async () => {
    const { reserve, alice, bob, carol, vault, vaultAddress, pool } = await deployFixture();
    const ten = ethers.parseEther("10");
    const thirty = ethers.parseEther("30");
    const twenty = ethers.parseEther("20");

    const reserveBefore = await ethers.provider.getBalance(reserve.address);
    await vault.connect(alice).depositNative(0, { value: ten });
    await vault.connect(bob).depositNative(0, { value: thirty });
    expect(await pool.totalAssets(ZERO)).to.equal(0n);
    expect((await ethers.provider.getBalance(reserve.address)) - reserveBefore).to.equal(ethers.parseEther("40"));

    // Only terms with active receipts can be funded, and the asset type must match.
    await expect(vault.connect(carol).fundEarningsNative(1, { value: ten })).to.be.revertedWith("no active principal");
    await expect(vault.connect(carol).fundEarningsNative(0, { value: 0 })).to.be.revertedWith("zero amount");
    await expect(vault.connect(carol).fundEarningsNative(2, { value: ten })).to.be.revertedWith("not native term");
    await expect(vault.connect(carol).fundEarningsToken(2, ten)).to.be.revertedWith("no active principal");
    await expect(vault.connect(carol).fundEarningsToken(0, ten)).to.be.revertedWith("not token term");

    // Carol funds 1 BNB extra: distributed over 40 BNB active principal = 0.025 per BNB.
    const extra = ethers.parseEther("1");
    await expect(vault.connect(carol).fundEarningsNative(0, { value: extra }))
      .to.emit(vault, "EarningsFunded")
      .withArgs(0n, carol.address, extra);
    expect(await vault.pendingEarnings(1)).to.equal(ethers.parseEther("0.25"));
    expect(await vault.pendingEarnings(2)).to.equal(ethers.parseEther("0.75"));

    // Carol deposits later (20 BNB, all to treasury) and does not participate in earlier funding.
    await vault.connect(carol).depositNative(0, { value: twenty });
    expect(await vault.pendingEarnings(3)).to.equal(0n);
    expect((await ethers.provider.getBalance(reserve.address)) - reserveBefore).to.equal(ethers.parseEther("60"));

    // Carol funds 60 BNB (the 100% principal return): 1 per BNB active principal.
    const principalReturn = ethers.parseEther("60");
    await expect(vault.connect(carol).fundEarningsNative(0, { value: principalReturn }))
      .to.emit(vault, "EarningsFunded")
      .withArgs(0n, carol.address, principalReturn);

    const alicePending = await vault.pendingEarnings(1);
    const bobPending = await vault.pendingEarnings(2);
    const carolPending = await vault.pendingEarnings(3);
    expect(alicePending).to.equal(ethers.parseEther("10.25")); // 100% + 0.25 extra
    expect(bobPending).to.equal(ethers.parseEther("30.75")); // 100% + 0.75 extra
    expect(carolPending).to.equal(ethers.parseEther("20")); // 100% (late deposit misses earlier extra)
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(ethers.parseEther("61"));

    // Locked receipts cannot be redeemed before maturity; non-holders cannot redeem.
    await expect(vault.connect(bob).redeem(2)).to.be.revertedWith("locked");
    await increaseTime(90 * DAY);
    await expect(vault.connect(alice).redeem(2)).to.be.revertedWith("not holder");

    // Bob redeems: receives his full 30 BNB deposit + 0.75 BNB extra from the vault (pool holds 0 BNB).
    const vaultBefore = await ethers.provider.getBalance(vaultAddress);
    const bobBefore = await ethers.provider.getBalance(bob.address);
    const tx = await vault.connect(bob).redeem(2);
    const r = await tx.wait();
    const gas = r.gasUsed * r.gasPrice;
    const bobAfter = await ethers.provider.getBalance(bob.address);
    expect(bobAfter + gas - bobBefore).to.equal(bobPending);
    await expect(tx).to.emit(vault, "Redeemed").withArgs(2n, bob.address, 0n, bobPending, bobPending);
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(vaultBefore - bobPending);
    expect(await pool.totalAssets(ZERO)).to.equal(0n);
    expect(await vault.termPrincipal(0)).to.equal(ethers.parseEther("30"));
    expect(await vault.termDeployed(0)).to.equal(0n);
    expect(await vault.pendingEarnings(2)).to.equal(0n);
    await expect(vault.ownerOf(2)).to.be.revertedWithCustomError(vault, "ERC721NonexistentToken");
    await expect(vault.connect(bob).redeem(2)).to.be.revertedWith("not active");

    // Remaining receipts redeem 100% + extra; pause only blocks new deposits.
    await vault.connect(alice).redeem(1);
    expect(await vault.pendingEarnings(3)).to.equal(carolPending);
    await vault.connect(carol).redeem(3);
    expect(await vault.termPrincipal(0)).to.equal(0n);
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(0n);
    // Treasury kept the 60 BNB deposits; the operator funded 61 BNB back (60 principal return + 1 extra earnings).
    expect((await ethers.provider.getBalance(reserve.address)) - reserveBefore).to.equal(ethers.parseEther("60"));
  });

  it("lets the operator return the 25% USDC liquidity reserve as funded earnings so the holder receives 100% of the deposit", async () => {
    const { owner, reserve, alice, vault, vaultAddress, pool, poolAddress, usdc, usdcAddress } = await deployFixture();
    const amount = ethers.parseEther("10000");
    const reservePart = ethers.parseEther("2500");
    await fundUsdc(usdc, alice, amount);
    await usdc.connect(alice).approve(vaultAddress, amount);
    await vault.connect(alice).depositToken(2, amount);
    expect(await usdc.balanceOf(reserve.address)).to.equal(reservePart);
    expect(await usdc.balanceOf(poolAddress)).to.equal(ethers.parseEther("7500"));

    // Operator returns the 25% liquidity reserve into the vault for term 2.
    await fundUsdc(usdc, owner, reservePart);
    await usdc.connect(owner).approve(vaultAddress, reservePart);
    await expect(vault.connect(owner).fundEarningsToken(2, reservePart))
      .to.emit(vault, "EarningsFunded")
      .withArgs(2n, owner.address, reservePart);
    const pending = await vault.pendingEarnings(1);
    // Funding 2,500 USDC over 7,500 deployed leaves only wei-level rounding dust in the vault.
    expect(reservePart - pending <= 1_000_000n && pending <= reservePart).to.equal(true);

    await increaseTime(180 * DAY);
    const before = await usdc.balanceOf(alice.address);
    await vault.connect(alice).redeem(1);
    const received = (await usdc.balanceOf(alice.address)) - before;
    // 7,500 deployed from the pool + ~2,500 funded reserve return = 100% of the deposit.
    expect(received).to.equal(ethers.parseEther("7500") + pending);
    expect(amount - received <= 1_000_000n).to.equal(true);
    expect(await usdc.balanceOf(reserve.address)).to.equal(reservePart);
    expect(await pool.totalAssets(usdcAddress)).to.equal(0n);
    expect(await vault.termPrincipal(2)).to.equal(0n);
    expect(await vault.termDeployed(2)).to.equal(0n);
    expect(await usdc.balanceOf(vaultAddress) <= 1_000_000n).to.equal(true);
  });

  it("handles USDC additional funded earnings and redemption with the 25/75 split", async () => {
    const { owner, reserve, alice, vault, vaultAddress, pool, usdc, usdcAddress } = await deployFixture();
    const amount = ethers.parseEther("10000");
    await fundUsdc(usdc, alice, amount);
    await usdc.connect(alice).approve(vaultAddress, amount);
    await vault.connect(alice).depositToken(2, amount);
    expect(await usdc.balanceOf(reserve.address)).to.equal(ethers.parseEther("2500"));
    expect(await usdc.balanceOf(await pool.getAddress())).to.equal(ethers.parseEther("7500"));

    const earnings = ethers.parseEther("1000");
    await fundUsdc(usdc, owner, earnings);
    await usdc.connect(owner).approve(vaultAddress, earnings);
    await expect(vault.connect(owner).fundEarningsToken(2, earnings))
      .to.emit(vault, "EarningsFunded")
      .withArgs(2n, owner.address, earnings);
    expect(await usdc.balanceOf(vaultAddress)).to.equal(earnings);

    const pending = await vault.pendingEarnings(1);
    expect(pending <= earnings && earnings - pending <= 1_000_000n).to.equal(true);

    await expect(vault.connect(owner).fundEarningsNative(2, { value: 1n })).to.be.revertedWith("not native term");
    await expect(vault.connect(owner).fundEarningsToken(0, 1n)).to.be.revertedWith("not token term");
    await expect(vault.connect(owner).fundEarningsToken(2, 0)).to.be.revertedWith("zero amount");

    await increaseTime(180 * DAY);
    const before = await usdc.balanceOf(alice.address);
    await vault.connect(alice).redeem(1);
    const after = await usdc.balanceOf(alice.address);
    // Alice gets the deployed 7,500 + funded earnings; the reserve treasury keeps 2,500.
    expect(after - before).to.equal(ethers.parseEther("7500") + pending);
    expect(await usdc.balanceOf(reserve.address)).to.equal(ethers.parseEther("2500"));
    expect(await pool.totalAssets(usdcAddress)).to.equal(0n);
    expect(await vault.termPrincipal(2)).to.equal(0n);
    expect(await vault.termDeployed(2)).to.equal(0n);
    const dust = await usdc.balanceOf(vaultAddress);
    expect(dust <= 1_000_000n).to.equal(true);
  });

  it("gives the owner no path to withdraw pool principal or funded payouts", async () => {
    const { owner, reserve, alice, vault, vaultAddress, pool, usdcAddress } = await deployFixture();
    const reserveBefore = await ethers.provider.getBalance(reserve.address);
    const ten = ethers.parseEther("10");
    await vault.connect(alice).depositNative(0, { value: ten });
    await vault.connect(owner).fundEarningsNative(0, { value: ethers.parseEther("1") });

    // Pool only accepts calls from the vault and always sends back to the vault.
    await expect(pool.connect(owner).withdraw(ZERO, 1n)).to.be.revertedWith("only vault");
    await expect(pool.connect(owner).depositNative({ value: 1n })).to.be.revertedWith("only vault");
    await expect(pool.connect(owner).depositToken(usdcAddress, 1n)).to.be.revertedWith("only vault");
    await expect(vault.connect(owner).redeem(1)).to.be.revertedWith("not holder");
    // Vault holds only the funded amount (1 BNB), never the treasury-managed principal.
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(ethers.parseEther("1"));

    // Tokens sent directly to the vault cannot be rescued by the owner (no sweep function).
    const MockUSDC = await ethers.getContractFactory("MockUSDC");
    const stray = await MockUSDC.deploy();
    await stray.mint(vaultAddress, 1000n);
    expect(await stray.balanceOf(vaultAddress)).to.equal(1000n);

    // Pausing blocks only new deposits.
    await vault.connect(owner).setDepositsPaused(true);
    await expect(vault.connect(alice).depositNative(0, { value: ten })).to.be.revertedWith("paused");
    await increaseTime(90 * DAY);
    // Only 1 of 10 BNB funded: redemption is blocked so the receipt cannot be burned for less than 100%.
    await expect(vault.connect(alice).redeem(1)).to.be.revertedWith("payout not funded");

    // Funding the 10 BNB principal unlocks redemption of 100% (10 BNB) + the 1 BNB already funded.
    await vault.connect(owner).fundEarningsNative(0, { value: ten });
    const before = await ethers.provider.getBalance(alice.address);
    const tx = await vault.connect(alice).redeem(1);
    const r = await tx.wait();
    const gas = r.gasUsed * r.gasPrice;
    const after = await ethers.provider.getBalance(alice.address);
    expect(after + gas - before).to.equal(ethers.parseEther("11"));
    await expect(vault.ownerOf(1)).to.be.revertedWithCustomError(vault, "ERC721NonexistentToken");
    expect((await ethers.provider.getBalance(reserve.address)) - reserveBefore).to.equal(ten);
  });

  it("rejects BNB redemption until the 100% treasury payout is funded", async () => {
    const { owner, reserve, alice, vault, vaultAddress } = await deployFixture();
    const ten = ethers.parseEther("10");
    const reserveBefore = await ethers.provider.getBalance(reserve.address);
    await vault.connect(alice).depositNative(0, { value: ten });
    await increaseTime(90 * DAY);

    await expect(vault.connect(alice).redeem(1)).to.be.revertedWith("payout not funded");

    // Partial funding (4.999 BNB) is not enough: the receipt stays active and is not burned.
    await vault.connect(owner).fundEarningsNative(0, { value: ethers.parseEther("4.999") });
    await expect(vault.connect(alice).redeem(1)).to.be.revertedWith("payout not funded");
    expect(await vault.ownerOf(1)).to.equal(alice.address);

    // Remaining 5.002 BNB brings the payout to 10.001 BNB (100% + 0.001 extra).
    await vault.connect(owner).fundEarningsNative(0, { value: ethers.parseEther("5.002") });
    const pending = await vault.pendingEarnings(1);
    expect(pending).to.equal(ethers.parseEther("10.001"));

    const before = await ethers.provider.getBalance(alice.address);
    const tx = await vault.connect(alice).redeem(1);
    const r = await tx.wait();
    const gas = r.gasUsed * r.gasPrice;
    const after = await ethers.provider.getBalance(alice.address);
    expect(after + gas - before).to.equal(pending);
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(0n);
    await expect(vault.ownerOf(1)).to.be.revertedWithCustomError(vault, "ERC721NonexistentToken");
    expect((await ethers.provider.getBalance(reserve.address)) - reserveBefore).to.equal(ten);
  });

  it("supports two-step ownership handover to a new operator", async () => {
    const { owner, newOwner, alice, vault } = await deployFixture();
    await vault.connect(owner).transferOwnership(newOwner.address);
    expect(await vault.owner()).to.equal(owner.address);
    expect(await vault.pendingOwner()).to.equal(newOwner.address);
    await vault.connect(newOwner).acceptOwnership();
    expect(await vault.owner()).to.equal(newOwner.address);

    await expect(vault.connect(owner).configureTerm(4, ZERO, DAY, 1n, 100n, true)).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    await vault.connect(newOwner).configureTerm(4, ZERO, DAY, 1n, ethers.parseEther("100"), true);
    await vault.connect(alice).depositNative(4, { value: 1n });
    const d = await vault.getDeposit(1);
    expect(d.termId).to.equal(4n);
    expect(d.maturity - d.depositedAt).to.equal(BigInt(DAY));
  });

  it("paginates receipts through getDeposits with a bounded page size", async () => {
    const { alice, bob, carol, vault, vaultAddress, usdc } = await deployFixture();
    const ten = ethers.parseEther("10");
    const twenty = ethers.parseEther("20");
    const fiveThousand = ethers.parseEther("5000");
    await vault.connect(alice).depositNative(0, { value: ten }); // id 1
    await vault.connect(bob).depositNative(0, { value: twenty }); // id 2
    await fundUsdc(usdc, carol, fiveThousand);
    await usdc.connect(carol).approve(vaultAddress, fiveThousand);
    await vault.connect(carol).depositToken(2, fiveThousand); // id 3

    const page1 = await vault.getDeposits(1, 2);
    expect(page1.length).to.equal(2);
    expect(page1[0].principal).to.equal(ten);
    expect(page1[0].reserve).to.equal(ten); // BNB: 100% operator treasury
    expect(page1[0].deployed).to.equal(0n);
    expect(page1[1].principal).to.equal(twenty);
    expect(page1[1].reserve).to.equal(twenty);
    expect(page1[1].deployed).to.equal(0n);
    expect(page1[0].termId).to.equal(0n);
    expect(page1[1].termId).to.equal(0n);

    const page2 = await vault.getDeposits(3, 100);
    expect(page2.length).to.equal(1);
    expect(page2[0].principal).to.equal(fiveThousand);
    expect(page2[0].reserve).to.equal(ethers.parseEther("1250"));
    expect(page2[0].deployed).to.equal(ethers.parseEther("3750"));
    expect(page2[0].termId).to.equal(2n);

    const fromZero = await vault.getDeposits(0, 1);
    expect(fromZero.length).to.equal(1);
    expect((await vault.getDeposits(4, 10)).length).to.equal(0);
    expect((await vault.getDeposits(100, 10)).length).to.equal(0);
    await expect(vault.getDeposits(1, 101)).to.be.revertedWith("page too large");
  });

  it("split() rounds the 25% reserve down and allocation() keeps reserve + deployed = principal", async () => {
    const { vault, usdcAddress } = await deployFixture();
    for (const raw of ["1", "3", "7", "999999999999999999", "1000000000000000001", "123456789012345678901234567890"]) {
      const amount = BigInt(raw);
      const [reserve, deployed] = await vault.split(amount);
      expect(reserve).to.equal(amount / 4n);
      expect(reserve + deployed).to.equal(amount);
      const [uReserve, uDeployed] = await vault.allocation(usdcAddress, amount);
      expect(uReserve).to.equal(amount / 4n);
      expect(uReserve + uDeployed).to.equal(amount);
      const [bnbReserve, bnbDeployed] = await vault.allocation(ZERO, amount);
      expect(bnbReserve).to.equal(amount);
      expect(bnbDeployed).to.equal(0n);
      expect(bnbReserve + bnbDeployed).to.equal(amount);
    }
  });

  it("blocks reentrancy on native redemption and pays only once", async () => {
    const { owner, vault, vaultAddress, pool, poolAddress } = await deployFixture();
    const Receiver = await ethers.getContractFactory("ReentrantReceiver");
    const attacker = await Receiver.deploy(vaultAddress);
    await attacker.waitForDeployment();
    const attackerAddress = await attacker.getAddress();

    const amount = ethers.parseEther("10");
    await attacker.open(0, { value: amount });
    expect(await vault.ownerOf(1)).to.equal(attackerAddress);

    // Fund 10.25 BNB (100% principal return + 0.25 BNB extra) for the treasury-managed payout.
    const funding = ethers.parseEther("10.25");
    await vault.connect(owner).fundEarningsNative(0, { value: funding });
    const pending = await vault.pendingEarnings(1);
    expect(pending).to.equal(funding);
    await increaseTime(90 * DAY);

    const poolBefore = await ethers.provider.getBalance(poolAddress);
    await attacker.attackRedeem();

    // Paid exactly once from the vault; the pool holds no BNB.
    const received = await attacker.received();
    expect(received).to.equal(funding);
    expect(await attacker.reentrySucceeded()).to.equal(false);
    expect(await ethers.provider.getBalance(poolAddress)).to.equal(poolBefore);
    expect(poolBefore).to.equal(0n);
    expect(await vault.termPrincipal(0)).to.equal(0n);
    expect(await vault.termDeployed(0)).to.equal(0n);
    expect(await ethers.provider.getBalance(vaultAddress)).to.equal(0n);
    await expect(vault.ownerOf(1)).to.be.revertedWithCustomError(vault, "ERC721NonexistentToken");
  });
});
