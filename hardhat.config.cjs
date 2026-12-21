require("dotenv/config");
require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

// Reproducible local compiler: use the pinned solc-js package (0.8.24).
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({ solcVersion }) => {
  const longVersion = require("solc").version();
  if (solcVersion !== "0.8.24" || !longVersion.startsWith("0.8.24+commit.e11b9ed9.")) {
    throw new Error("Unexpected solc build for the Vestria Liquidity Vault workspace");
  }
  return {
    compilerPath: require.resolve("solc/soljson.js"),
    isSolcJs: true,
    version: solcVersion,
    longVersion,
  };
});

const networks = {
  hardhat: { chainId: 31337, allowUnlimitedContractSize: false },
};

function addNetwork(name, chainId, url, key) {
  if (!url) return;
  networks[name] = {
    url,
    chainId,
    accounts: key ? [key] : [],
  };
}

// Public RPC defaults are only used when a deployer key is explicitly provided
// via the environment. Never commit a private key to this repository.
addNetwork(
  "bscTestnet",
  97,
  process.env.BSC_TESTNET_RPC_URL || "https://data-seed-prebsc-1-s1.binance.org:8545",
  process.env.DEPLOYER_PRIVATE_KEY
);
addNetwork(
  "bsc",
  56,
  process.env.BSC_RPC_URL || "https://bsc-rpc.publicnode.com",
  process.env.DEPLOYER_PRIVATE_KEY
);

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 200 },
      metadata: { bytecodeHash: "ipfs" },
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  networks,
  mocha: { timeout: 120000 },
};
