import {
  CaveatType,
  ScopeType,
  createDelegation,
  getSmartAccountsEnvironment,
} from '@metamask/smart-accounts-kit';
import { encodeAbiParameters, encodeFunctionData, parseAbi } from 'viem';

export const CHAIN_ID = 84532;
export const DELEGATION_DAYS = 30;

export const ADDRESSES = {
  faucet: '0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc',
  pool: '0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27',
  router: '0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4',
  usdc: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f',
  weth: '0x4200000000000000000000000000000000000006',
};

export const AMOUNTS = {
  faucetUsdc: 1_000_000n, // 1 USDC
  supplyUsdc: 10_000_000n, // 10 USDC
  borrowUsdc: 10_000_000n, // 10 USDC
  repayUsdc: 10_000_000n, // 10 USDC
  withdrawUsdc: 5_000_000n, // 5 USDC
  swapEth: 1_000_000_000_000_000n, // 0.001 ETH
  swapUsdc: 1_000_000n, // 1 USDC
  poolFee: 3000,
};

export const ABIS = {
  faucet: parseAbi(['function mint(address token,address to,uint256 amount) returns (uint256)']),
  erc20: parseAbi([
    'function approve(address spender,uint256 amount) returns (bool)',
    'function allowance(address owner,address spender) view returns (uint256)',
    'function balanceOf(address account) view returns (uint256)',
  ]),
  pool: parseAbi([
    'function supply(address asset,uint256 amount,address onBehalfOf,uint16 referralCode)',
    'function borrow(address asset,uint256 amount,uint256 interestRateMode,uint16 referralCode,address onBehalfOf)',
    'function repay(address asset,uint256 amount,uint256 interestRateMode,address onBehalfOf) returns (uint256)',
    'function withdraw(address asset,uint256 amount,address to) returns (uint256)',
    'function getUserAccountData(address user) view returns (uint256 totalCollateralBase,uint256 totalDebtBase,uint256 availableBorrowsBase,uint256 currentLiquidationThreshold,uint256 ltv,uint256 healthFactor)',
  ]),
  router: parseAbi([
    'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
  ]),
};

const word = (type, value) => encodeAbiParameters([{ type }], [value]);
// Function calldata = 4-byte selector + 32-byte ABI words.
const argWord = (index, type, value) => ({ startIndex: 4 + index * 32, value: word(type, value) });

function fixedAction({ id, label, description, limit, target, signature, data, value = 0n }) {
  return {
    id,
    label,
    description,
    limit,
    target,
    signature,
    value,
    exactCalldata: data,
    execution: { to: target, value, data },
  };
}

function swapAction({ id, label, description, delegator, tokenIn, tokenOut, amountIn, value }) {
  const signature = 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))';
  const makeData = (amountOutMinimum = 0n) =>
    encodeFunctionData({
      abi: ABIS.router,
      functionName: 'exactInputSingle',
      args: [
        {
          tokenIn,
          tokenOut,
          fee: AMOUNTS.poolFee,
          recipient: delegator,
          amountIn,
          amountOutMinimum,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
  return {
    id,
    label,
    description,
    limit: 40,
    target: ADDRESSES.router,
    signature,
    value,
    allowedCalldata: [
      argWord(0, 'address', tokenIn),
      argWord(1, 'address', tokenOut),
      argWord(2, 'uint24', AMOUNTS.poolFee),
      argWord(3, 'address', delegator),
      argWord(4, 'uint256', amountIn),
    ],
    execution: { to: ADDRESSES.router, value, data: makeData(0n) },
    makeData,
  };
}

export function buildActions(delegator) {
  const { faucet, pool, router, usdc, weth } = ADDRESSES;
  return [
    fixedAction({
      id: 'faucet-mint-usdc',
      label: 'Faucet 1 USDC',
      description: 'Mint đúng 1 Aave test USDC về ví của bạn.',
      limit: 40,
      target: faucet,
      signature: 'mint(address,address,uint256)',
      data: encodeFunctionData({
        abi: ABIS.faucet,
        functionName: 'mint',
        args: [usdc, delegator, AMOUNTS.faucetUsdc],
      }),
    }),
    fixedAction({
      id: 'approve-pool-10-usdc',
      label: 'Approve Aave Pool 10 USDC',
      description: 'Approve đúng 10 USDC cho Aave Pool; dùng cho supply và repay, tối đa 70 lượt.',
      limit: 70,
      target: usdc,
      signature: 'approve(address,uint256)',
      data: encodeFunctionData({
        abi: ABIS.erc20,
        functionName: 'approve',
        args: [pool, AMOUNTS.supplyUsdc],
      }),
    }),
    fixedAction({
      id: 'supply-10-usdc',
      label: 'Supply 10 USDC',
      description: 'Supply đúng 10 USDC vào Aave cho chính ví của bạn.',
      limit: 40,
      target: pool,
      signature: 'supply(address,uint256,address,uint16)',
      data: encodeFunctionData({
        abi: ABIS.pool,
        functionName: 'supply',
        args: [usdc, AMOUNTS.supplyUsdc, delegator, 0],
      }),
    }),
    fixedAction({
      id: 'borrow-10-usdc',
      label: 'Borrow 10 USDC',
      description: 'Borrow đúng 10 USDC lãi suất biến đổi cho chính ví của bạn.',
      limit: 40,
      target: pool,
      signature: 'borrow(address,uint256,uint256,uint16,address)',
      data: encodeFunctionData({
        abi: ABIS.pool,
        functionName: 'borrow',
        args: [usdc, AMOUNTS.borrowUsdc, 2n, 0, delegator],
      }),
    }),
    fixedAction({
      id: 'repay-10-usdc',
      label: 'Repay 10 USDC',
      description: 'Repay đúng 10 USDC khoản vay biến đổi của chính ví của bạn.',
      limit: 40,
      target: pool,
      signature: 'repay(address,uint256,uint256,address)',
      data: encodeFunctionData({
        abi: ABIS.pool,
        functionName: 'repay',
        args: [usdc, AMOUNTS.repayUsdc, 2n, delegator],
      }),
    }),
    fixedAction({
      id: 'withdraw-5-usdc',
      label: 'Withdraw 5 USDC',
      description: 'Withdraw đúng 5 USDC từ Aave về ví của bạn.',
      limit: 40,
      target: pool,
      signature: 'withdraw(address,uint256,address)',
      data: encodeFunctionData({
        abi: ABIS.pool,
        functionName: 'withdraw',
        args: [usdc, AMOUNTS.withdrawUsdc, delegator],
      }),
    }),
    swapAction({
      id: 'swap-0001-eth-usdc',
      label: 'Swap 0,001 ETH → USDC',
      description: 'Swap đúng 0,001 ETH qua Uniswap V3, nhận USDC về ví của bạn; value tối đa 0,001 ETH.',
      delegator,
      tokenIn: weth,
      tokenOut: usdc,
      amountIn: AMOUNTS.swapEth,
      value: AMOUNTS.swapEth,
    }),
    fixedAction({
      id: 'approve-router-1-usdc',
      label: 'Approve Uniswap Router 1 USDC',
      description: 'Approve đúng 1 USDC cho Uniswap SwapRouter02.',
      limit: 40,
      target: usdc,
      signature: 'approve(address,uint256)',
      data: encodeFunctionData({
        abi: ABIS.erc20,
        functionName: 'approve',
        args: [router, AMOUNTS.swapUsdc],
      }),
    }),
    swapAction({
      id: 'swap-1-usdc-weth',
      label: 'Swap 1 USDC → WETH',
      description: 'Swap đúng 1 USDC qua Uniswap V3, nhận WETH về ví của bạn.',
      delegator,
      tokenIn: usdc,
      tokenOut: weth,
      amountIn: AMOUNTS.swapUsdc,
      value: 0n,
    }),
  ];
}

export function buildDelegations({ delegator, delegate, nowSeconds, expirySeconds, saltFor }) {
  const environment = getSmartAccountsEnvironment(CHAIN_ID);
  return buildActions(delegator).map((action) => {
    const scope = {
      type: ScopeType.FunctionCall,
      targets: [action.target],
      selectors: [action.signature],
      valueLte: { maxValue: action.value },
      ...(action.exactCalldata
        ? { exactCalldata: { calldata: action.exactCalldata } }
        : { allowedCalldata: action.allowedCalldata }),
    };
    const delegation = createDelegation({
      environment,
      from: delegator,
      to: delegate,
      scope,
      caveats: [
        {
          type: CaveatType.Timestamp,
          afterThreshold: nowSeconds - 300,
          beforeThreshold: expirySeconds,
        },
        { type: CaveatType.LimitedCalls, limit: action.limit },
      ],
      ...(saltFor ? { salt: saltFor(action.id) } : {}),
    });
    return { ...action, delegation };
  });
}

export const DAILY_SEQUENCE = [
  'faucet-mint-usdc',
  'approve-pool-10-usdc',
  'supply-10-usdc',
  'borrow-10-usdc',
  'approve-pool-10-usdc',
  'repay-10-usdc',
  'withdraw-5-usdc',
  'swap-0001-eth-usdc',
  'approve-router-1-usdc',
  'swap-1-usdc-weth',
];
