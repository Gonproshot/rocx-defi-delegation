import { getSmartAccountsEnvironment } from '@metamask/smart-accounts-kit';
import { signDelegationActions } from '@metamask/smart-accounts-kit/actions';
import { createWalletClient, custom, getAddress, isAddress } from 'viem';
import { baseSepolia } from 'viem/chains';
import { ADDRESSES, CHAIN_ID, DELEGATION_DAYS, buildActions, buildDelegations } from './config.mjs';

const params = new URLSearchParams(location.search);
const delegatorParam = params.get('delegator') || '';
const delegateParam = params.get('delegate') || '';
const $ = (id) => document.getElementById(id);
const logEl = $('log');
let signedPayload = null;

function log(message) {
  logEl.textContent += `${message}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function fail(message) {
  $('status').textContent = message;
  $('status').className = 'status error';
  log(`LỖI: ${message}`);
}

if (!isAddress(delegatorParam) || !isAddress(delegateParam)) {
  fail('Link thiếu hoặc sai địa chỉ delegator/delegate. Hãy mở đúng link Muse gửi.');
  throw new Error('invalid params');
}
const delegator = getAddress(delegatorParam);
const delegate = getAddress(delegateParam);
const environment = getSmartAccountsEnvironment(CHAIN_ID);

$('delegator').textContent = delegator;
$('delegate').textContent = delegate;
$('manager').textContent = environment.DelegationManager;

const actions = buildActions(delegator);
$('actions').innerHTML = actions
  .map(
    (a) => `<li><strong>${a.label}</strong> — ${a.description}<br>
      <span class="muted">Target ${a.target} · Method ${a.signature} · Tối đa ${a.limit} lượt · Value tối đa ${a.value.toString()} wei</span></li>`,
  )
  .join('');

async function ensureWallet() {
  if (!window.ethereum) throw new Error('Không thấy MetaMask trong trình duyệt này. Hãy mở link bằng Chrome có MetaMask.');
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  const account = getAddress(accounts[0]);
  if (account !== delegator) {
    throw new Error(`MetaMask đang chọn ${account}, không phải ví RocX ${delegator}. Hãy chuyển đúng tài khoản rồi thử lại.`);
  }
  try {
    await window.ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0x14a34' }],
    });
  } catch (error) {
    if (error?.code === 4902) {
      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x14a34',
            chainName: 'Base Sepolia',
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: ['https://sepolia.base.org'],
            blockExplorerUrls: ['https://base-sepolia.blockscout.com'],
          },
        ],
      });
    } else {
      throw error;
    }
  }
  const code = await window.ethereum.request({ method: 'eth_getCode', params: [delegator, 'latest'] });
  const expected = `0xef0100${environment.implementations.EIP7702StatelessDeleGatorImpl.slice(2)}`.toLowerCase();
  if ((code || '').toLowerCase() !== expected) {
    throw new Error('Ví chưa ở trạng thái MetaMask smart account EIP-7702 như đã kiểm tra. Dừng lại và báo Muse, đừng ký.');
  }
  return account;
}

function randomSalt() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

$('connect').addEventListener('click', async () => {
  try {
    $('status').textContent = 'Đang kiểm tra MetaMask...';
    $('status').className = 'status';
    await ensureWallet();
    $('status').textContent = 'Đúng ví RocX, đúng Base Sepolia, đúng smart account. Bạn có thể ký 9 delegation.';
    $('status').className = 'status ok';
    $('sign').disabled = false;
    $('fund').disabled = false;
    log('Kiểm tra ví đạt.');
  } catch (error) {
    fail(error?.message || String(error));
  }
});

$('sign').addEventListener('click', async () => {
  try {
    $('sign').disabled = true;
    await ensureWallet();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expirySeconds = nowSeconds + DELEGATION_DAYS * 86400;
    $('expiry').textContent = new Date(expirySeconds * 1000).toLocaleString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    const items = buildDelegations({
      delegator,
      delegate,
      nowSeconds,
      expirySeconds,
      saltFor: () => randomSalt(),
    });
    const walletClient = createWalletClient({
      account: delegator,
      chain: baseSepolia,
      transport: custom(window.ethereum),
    }).extend(signDelegationActions());

    const signed = [];
    for (const [index, item] of items.entries()) {
      $('status').textContent = `Đang ký ${index + 1}/9: ${item.label}. Kiểm tra MetaMask là Base Sepolia rồi bấm Sign.`;
      log(`Ký ${index + 1}/9: ${item.label}`);
      const signature = await walletClient.signDelegation({
        account: delegator,
        delegation: item.delegation,
        delegationManager: environment.DelegationManager,
        chainId: CHAIN_ID,
      });
      signed.push({
        id: item.id,
        label: item.label,
        limit: item.limit,
        delegation: { ...item.delegation, signature },
      });
    }

    signedPayload = {
      version: 1,
      purpose: 'RocX DeFi automation on Base Sepolia only',
      chainId: CHAIN_ID,
      delegator,
      delegate,
      delegationManager: environment.DelegationManager,
      createdAt: new Date(nowSeconds * 1000).toISOString(),
      expiresAt: new Date(expirySeconds * 1000).toISOString(),
      contracts: ADDRESSES,
      delegations: signed,
    };
    $('download').disabled = false;
    $('copy').disabled = false;
    $('status').textContent = 'Đã ký đủ 9/9. Hãy tải file JSON và gửi lại cho Muse trong chat.';
    $('status').className = 'status ok';
    log('Đã ký đủ 9/9 delegation.');
  } catch (error) {
    $('sign').disabled = false;
    fail(error?.message || String(error));
  }
});

$('download').addEventListener('click', () => {
  if (!signedPayload) return;
  const blob = new Blob([JSON.stringify(signedPayload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rocx-defi-signed-delegations.json';
  a.click();
  URL.revokeObjectURL(url);
});

$('copy').addEventListener('click', async () => {
  if (!signedPayload) return;
  await navigator.clipboard.writeText(JSON.stringify(signedPayload, null, 2));
  $('status').textContent = 'Đã copy JSON. Bạn có thể dán vào chat, nhưng tải file rồi gửi sẽ gọn hơn.';
  $('status').className = 'status ok';
});

$('fund').addEventListener('click', async () => {
  try {
    await ensureWallet();
    $('status').textContent = 'MetaMask sẽ hỏi gửi 0,01 ETH test Base Sepolia làm gas cho session key.';
    const hash = await window.ethereum.request({
      method: 'eth_sendTransaction',
      params: [
        {
          from: delegator,
          to: delegate,
          value: '0x2386f26fc10000', // 0.01 ETH
        },
      ],
    });
    $('status').textContent = `Đã gửi gas test. Tx: ${hash}`;
    $('status').className = 'status ok';
    log(`Gas funding tx: ${hash}`);
  } catch (error) {
    fail(error?.message || String(error));
  }
});
