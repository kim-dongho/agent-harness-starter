/**
 * @fileoverview 블록체인 스택 보일러플레이트 생성기
 *
 * Solidity(Hardhat/Foundry), Solana(Anchor), Move(Sui/Aptos),
 * TON(Tact), CosmWasm 프로젝트의 기본 구조를 생성한다.
 */
import path from 'node:path';
import fs from 'fs-extra';

/**
 * Solidity Hardhat 프로젝트 보일러플레이트를 생성한다.
 *
 * contracts/, scripts/, test/ 디렉토리와 hardhat.config.ts, 예제 컨트랙트를 생성한다.
 *
 * @param dir - 프로젝트 디렉토리 절대 경로
 */
export async function setupSolidityHardhat(dir: string): Promise<void> {
  await fs.ensureDir(path.join(dir, 'contracts'));
  await fs.ensureDir(path.join(dir, 'scripts'));
  await fs.ensureDir(path.join(dir, 'test'));

  await fs.writeJson(path.join(dir, 'package.json'), {
    name: path.basename(dir), version: '0.1.0',
    scripts: { compile: 'hardhat compile', test: 'hardhat test', deploy: 'hardhat run scripts/deploy.js', build: 'echo "No build step"', dev: 'echo "No dev step"' },
    devDependencies: { hardhat: '^2.22.0', '@nomicfoundation/hardhat-toolbox': '^5' },
  }, { spaces: 2 });

  await fs.writeFile(path.join(dir, 'hardhat.config.js'), `require("@nomicfoundation/hardhat-toolbox");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = { solidity: "0.8.24" };
`);

  await fs.writeFile(path.join(dir, 'scripts/deploy.js'), `const { ethers } = require("hardhat");

async function main() {
  const Lock = await ethers.getContractFactory("Lock");
  const unlockTime = Math.floor(Date.now() / 1000) + 60;
  const lock = await Lock.deploy(unlockTime, { value: ethers.parseEther("0.001") });
  await lock.waitForDeployment();
  console.log("Lock deployed to:", await lock.getAddress());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`);

  await fs.writeFile(path.join(dir, 'contracts/Lock.sol'), `// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract Lock {
    uint256 public unlockTime;
    address payable public owner;

    event Withdrawal(uint256 amount, uint256 when);

    constructor(uint256 _unlockTime) payable {
        require(block.timestamp < _unlockTime, "Unlock time should be in the future");
        unlockTime = _unlockTime;
        owner = payable(msg.sender);
    }

    function withdraw() external {
        require(block.timestamp >= unlockTime, "You can't withdraw yet");
        require(msg.sender == owner, "You aren't the owner");
        emit Withdrawal(address(this).balance, block.timestamp);
        owner.transfer(address(this).balance);
    }
}
`);

  await fs.writeFile(path.join(dir, '.gitignore'), 'node_modules\nartifacts\ncache\ntypechain-types\n.env\n');
}

/**
 * Solidity Foundry 프로젝트 보일러플레이트를 생성한다.
 *
 * src/, test/, script/ 디렉토리와 foundry.toml, 예제 컨트랙트를 생성한다.
 *
 * @param dir - 프로젝트 디렉토리 절대 경로
 */
export async function setupSolidityFoundry(dir: string): Promise<void> {
  await fs.ensureDir(path.join(dir, 'src'));
  await fs.ensureDir(path.join(dir, 'test'));
  await fs.ensureDir(path.join(dir, 'script'));
  await fs.ensureDir(path.join(dir, 'lib'));

  await fs.writeFile(path.join(dir, 'foundry.toml'), `[profile.default]\nsrc = "src"\nout = "out"\nlibs = ["lib"]\nsolc = "0.8.24"\n`);

  await fs.writeFile(path.join(dir, 'src/Counter.sol'), `// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract Counter {
    uint256 public number;

    function setNumber(uint256 newNumber) public { number = newNumber; }
    function increment() public { number++; }
}
`);

  await fs.writeFile(path.join(dir, 'test/Counter.t.sol'), `// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import "../src/Counter.sol";

contract CounterTest is Test {
    Counter public counter;

    function setUp() public { counter = new Counter(); counter.setNumber(0); }
    function test_Increment() public { counter.increment(); assertEq(counter.number(), 1); }
}
`);

  await fs.writeFile(path.join(dir, '.gitignore'), 'out/\ncache/\n.env\n');
}

/**
 * Solana Anchor 프로젝트 보일러플레이트를 생성한다.
 *
 * programs/, tests/ 디렉토리와 Anchor.toml, Cargo.toml, 예제 프로그램을 생성한다.
 *
 * @param dir - 프로젝트 디렉토리 절대 경로
 */
export async function setupSolanaAnchor(dir: string): Promise<void> {
  const name = path.basename(dir).replace(/-/g, '_');

  await fs.ensureDir(path.join(dir, `programs/${name}/src`));
  await fs.ensureDir(path.join(dir, 'tests'));
  await fs.ensureDir(path.join(dir, 'app'));

  await fs.writeFile(path.join(dir, 'Anchor.toml'), `[features]\nseeds = false\nskip-lint = false\n\n[programs.localnet]\n${name} = "11111111111111111111111111111111"\n\n[provider]\ncluster = "Localnet"\nwallet = "~/.config/solana/id.json"\n`);

  await fs.writeFile(path.join(dir, `programs/${name}/src/lib.rs`), `use anchor_lang::prelude::*;

declare_id!("11111111111111111111111111111111");

#[program]
pub mod ${name} {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        msg!("Greetings from: {:?}", ctx.program_id);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize {}
`);

  await fs.writeFile(path.join(dir, `programs/${name}/Cargo.toml`), `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n[lib]\ncrate-type = ["cdylib", "lib"]\n\n[dependencies]\nanchor-lang = "0.30.1"\n`);
  await fs.writeFile(path.join(dir, 'Cargo.toml'), `[workspace]\nmembers = ["programs/*"]\nresolver = "2"\n`);
  await fs.writeFile(path.join(dir, '.gitignore'), 'target/\nnode_modules/\ntest-ledger/\n.anchor/\n.env\n');
}

/**
 * Move Sui 프로젝트 보일러플레이트를 생성한다.
 *
 * sources/, tests/ 디렉토리와 Move.toml, 예제 모듈을 생성한다.
 *
 * @param dir - 프로젝트 디렉토리 절대 경로
 */
export async function setupMoveSui(dir: string): Promise<void> {
  const name = path.basename(dir).replace(/-/g, '_');
  await fs.ensureDir(path.join(dir, 'sources'));
  await fs.ensureDir(path.join(dir, 'tests'));

  await fs.writeFile(path.join(dir, 'Move.toml'), `[package]\nname = "${name}"\nedition = "2024.beta"\n\n[dependencies]\nSui = { git = "https://github.com/MystenLabs/sui.git", subdir = "crates/sui-framework/packages/sui-framework", rev = "framework/testnet" }\n\n[addresses]\n${name} = "0x0"\n`);

  await fs.writeFile(path.join(dir, `sources/${name}.move`), `module ${name}::${name} {
    use sui::object::{Self, UID};
    use sui::transfer;
    use sui::tx_context::{Self, TxContext};

    const E_OVERFLOW: u64 = 0;

    public struct Counter has key { id: UID, value: u64 }

    public entry fun create(ctx: &mut TxContext) {
        transfer::share_object(Counter { id: object::new(ctx), value: 0 });
    }

    public entry fun increment(counter: &mut Counter) {
        assert!(counter.value < 1_000_000, E_OVERFLOW);
        counter.value = counter.value + 1;
    }
    public fun value(counter: &Counter): u64 { counter.value }
}
`);

  await fs.writeFile(path.join(dir, '.gitignore'), 'build/\n');
}
