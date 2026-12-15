import {
  createPublicClient,
  createWalletClient,
  custom,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseEther,
} from 'viem';
import { baseSepolia } from 'viem/chains';
import { EXECUTOR_ABI, EXECUTOR_BYTECODE } from './executor-artifact.mjs';

const params = new URLSearchParams(location.search);
const ownerParam = params.get('owner') || params.get('delegator') || '';
const operatorParam = params.get('operator') || params.get('delegate') || '';
const $ = (id) => document.getElementById(id);
const logEl = $('log');

const ADDRESSES = {
  usdc: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f',
  ausdc: '0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC',
  debt: '0xFB3e85601b7fEb3691bbb8779Ef0E1069E347204',
};
const erc20Abi = parseAbi([
  'function approve(address spender,uint256 amount) returns (bool)',
  'function allowance(address owner,address spender) view returns (uint256)',
]);
const debtAbi = parseAbi([
  'function approveDelegation(address delegatee,uint256 amount)',
  'function borrowAllowance(address fromUser,address toUser) view returns (uint256)',
]);

let executor = params.get('executor') && isAddress(params.get('executor')) ? getAddress(params.get('executor')) : null;
let payload = null;
const hashes = {};

function log(message) {
  logEl.textContent += `${message}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}
function setStatus(message, kind = '') {
  $('status').textContent = message;
  $('status').className = `status ${kind}`.trim();
}
function fail(error) {
  const message = error?.shortMessage || error?.message || String(error);
  setStatus(`Lỗi: ${message}`, 'error');
  log(`LỖI: ${message}`);
}

if (!isAddress(ownerParam) || !isAddress(operatorParam)) {
  setStatus('Link thiếu hoặc sai địa chỉ owner/operator. Hãy mở đúng link Muse gửi.', 'error');
  throw new Error('invalid params');
}
const owner = getAddress(ownerParam);
const operator = getAddress(operatorParam);
$('owner').textContent = owner;
$('operator').textContent = operator;
if (executor) $('executor').textContent = executor;

const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http('https://base-sepolia-rpc.publicnode.com'),
});

async function ensureWallet() {
  if (!window.ethereum) throw new Error('Không thấy MetaMask. Hãy mở link bằng Chrome có MetaMask.');
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  const account = getAddress(accounts[0]);
  if (account !== owner) throw new Error(`MetaMask đang chọn ${account}, không phải ví RocX ${owner}.`);
  try {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] });
  } catch (error) {
    if (error?.code !== 4902) throw error;
    await window.ethereum.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: '0x14a34',
        chainName: 'Base Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: ['https://sepolia.base.org'],
        blockExplorerUrls: ['https://base-sepolia.blockscout.com'],
      }],
    });
  }
  return createWalletClient({ account: owner, chain: baseSepolia, transport: custom(window.ethereum) });
}

async function waitHash(label, hash) {
  hashes[label] = hash;
  log(`${label}: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`${label} bị revert: ${hash}`);
  log(`${label}: thành công, block ${receipt.blockNumber}`);
  return receipt;
}

async function validateExecutor(address) {
  const [code, contractOwner, contractOperator, expiresAt, disabled, runCount] = await Promise.all([
    publicClient.getCode({ address }),
    publicClient.readContract({ address, abi: EXECUTOR_ABI, functionName: 'owner' }),
    publicClient.readContract({ address, abi: EXECUTOR_ABI, functionName: 'operator' }),
    publicClient.readContract({ address, abi: EXECUTOR_ABI, functionName: 'expiresAt' }),
    publicClient.readContract({ address, abi: EXECUTOR_ABI, functionName: 'disabled' }),
    publicClient.readContract({ address, abi: EXECUTOR_ABI, functionName: 'runCount' }),
  ]);
  if (!code || code === '0x') throw new Error('Địa chỉ executor không có contract code.');
  if (getAddress(contractOwner) !== owner) throw new Error('Executor owner không khớp ví RocX.');
  if (getAddress(contractOperator) !== operator) throw new Error('Executor operator không khớp session key của Muse.');
  if (disabled) throw new Error('Executor đã bị disable.');
  log(`Executor hợp lệ, hết hạn ${new Date(Number(expiresAt) * 1000).toLocaleString('vi-VN')}, đã chạy ${runCount} lần.`);
}

$('connect').addEventListener('click', async () => {
  try {
    setStatus('Đang kiểm tra MetaMask...');
    await ensureWallet();
    if (executor) await validateExecutor(executor);
    setStatus('Đúng ví RocX và Base Sepolia. Bấm chạy 6 bước, MetaMask sẽ hỏi duyệt từng giao dịch testnet.', 'ok');
    $('run').disabled = false;
  } catch (error) {
    fail(error);
  }
});

$('useExisting').addEventListener('click', async () => {
  try {
    const value = $('existing').value.trim();
    if (!isAddress(value)) throw new Error('Địa chỉ executor chưa đúng.');
    executor = getAddress(value);
    $('executor').textContent = executor;
    await validateExecutor(executor);
    setStatus('Đã nhận executor có sẵn. Bấm kiểm tra MetaMask rồi chạy các bước còn thiếu.', 'ok');
  } catch (error) {
    fail(error);
  }
});

$('run').addEventListener('click', async () => {
  try {
    $('run').disabled = true;
    const walletClient = await ensureWallet();

    if (!executor) {
      setStatus('Bước 1/6: deploy executor contract 30 ngày. Kiểm tra Base Sepolia rồi duyệt trong MetaMask.');
      const hash = await walletClient.deployContract({
        abi: EXECUTOR_ABI,
        bytecode: EXECUTOR_BYTECODE,
        args: [owner, operator, 30n * 24n * 60n * 60n],
      });
      const receipt = await waitHash('deploy-executor', hash);
      executor = getAddress(receipt.contractAddress);
      $('executor').textContent = executor;
      log(`Executor: ${executor}`);
    } else {
      log(`Dùng executor có sẵn: ${executor}`);
    }
    await validateExecutor(executor);

    const [usdcAllowance, ausdcAllowance, creditAllowance, executorEth, operatorEth] = await Promise.all([
      publicClient.readContract({ address: ADDRESSES.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, executor] }),
      publicClient.readContract({ address: ADDRESSES.ausdc, abi: erc20Abi, functionName: 'allowance', args: [owner, executor] }),
      publicClient.readContract({ address: ADDRESSES.debt, abi: debtAbi, functionName: 'borrowAllowance', args: [owner, executor] }),
      publicClient.getBalance({ address: executor }),
      publicClient.getBalance({ address: operator }),
    ]);

    if (usdcAllowance < 630_000_000n) {
      setStatus('Bước 2/6: approve đúng 630 USDC test cho executor.');
      const hash = await walletClient.writeContract({
        address: ADDRESSES.usdc, abi: erc20Abi, functionName: 'approve', args: [executor, 630_000_000n],
      });
      await waitHash('approve-usdc-630', hash);
    } else log('Approve USDC đã đủ, bỏ qua.');

    if (ausdcAllowance < 150_000_000n) {
      setStatus('Bước 3/6: approve đúng 150 aUSDC cho executor để withdraw 5 USDC mỗi ngày.');
      const hash = await walletClient.writeContract({
        address: ADDRESSES.ausdc, abi: erc20Abi, functionName: 'approve', args: [executor, 150_000_000n],
      });
      await waitHash('approve-ausdc-150', hash);
    } else log('Approve aUSDC đã đủ, bỏ qua.');

    if (creditAllowance < 300_000_000n) {
      setStatus('Bước 4/6: credit delegation đúng 300 USDC để executor borrow hộ ví bạn.');
      const hash = await walletClient.writeContract({
        address: ADDRESSES.debt, abi: debtAbi, functionName: 'approveDelegation', args: [executor, 300_000_000n],
      });
      await waitHash('credit-delegation-300', hash);
    } else log('Credit delegation đã đủ, bỏ qua.');

    if (executorEth < parseEther('0.03')) {
      const amount = parseEther('0.03') - executorEth;
      setStatus(`Bước 5/6: nạp ${formatEther(amount)} ETH test vào executor cho 30 lần swap.`);
      const hash = await walletClient.sendTransaction({ to: executor, value: amount });
      await waitHash('fund-executor-eth', hash);
    } else log('Executor đã đủ ETH swap, bỏ qua.');

    if (operatorEth < parseEther('0.01')) {
      const amount = parseEther('0.01') - operatorEth;
      setStatus(`Bước 6/6: nạp ${formatEther(amount)} ETH test gas cho operator của Muse.`);
      const hash = await walletClient.sendTransaction({ to: operator, value: amount });
      await waitHash('fund-operator-gas', hash);
    } else log('Operator đã đủ gas, bỏ qua.');

    payload = {
      version: 1,
      purpose: 'RocX DeFi executor on Base Sepolia',
      chainId: 84532,
      owner,
      operator,
      executor,
      hashes,
      completedAt: new Date().toISOString(),
    };
    $('download').disabled = false;
    $('copy').disabled = false;
    setStatus('Hoàn tất 6/6. Tải file JSON và gửi lại cho Muse, hoặc copy địa chỉ executor gửi vào chat.', 'ok');
    log(`HOÀN TẤT. Executor: ${executor}`);
  } catch (error) {
    $('run').disabled = false;
    fail(error);
  }
});

$('download').addEventListener('click', () => {
  if (!payload) return;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rocx-defi-executor.json';
  a.click();
  URL.revokeObjectURL(url);
});

$('copy').addEventListener('click', async () => {
  if (!payload) return;
  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
  setStatus('Đã copy JSON executor. Dán vào chat cho Muse.', 'ok');
});
