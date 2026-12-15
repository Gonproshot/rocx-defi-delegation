// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IAaveFaucet {
    function mint(address token, address to, uint256 amount) external returns (uint256);
}

interface IAavePool {
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;
    function borrow(
        address asset,
        uint256 amount,
        uint256 interestRateMode,
        uint16 referralCode,
        address onBehalfOf
    ) external;
    function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf)
        external
        returns (uint256);
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
}

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @notice Narrow, immutable executor for one RocX testnet wallet on Base Sepolia.
/// @dev It can only run one fixed DeFi sequence per UTC day, at most 30 times,
///      and only when called by the operator. It has no arbitrary-call function.
contract RocXDeFiExecutor {
    address public immutable owner;
    address public immutable operator;
    uint256 public immutable expiresAt;

    address public constant FAUCET = 0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc;
    address public constant POOL = 0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27;
    address public constant ROUTER = 0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4;
    address public constant USDC = 0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f;
    address public constant AUSDC = 0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC;
    address public constant WETH = 0x4200000000000000000000000000000000000006;

    uint256 public constant FAUCET_AMOUNT = 1_000_000; // 1 USDC
    uint256 public constant SUPPLY_AMOUNT = 10_000_000; // 10 USDC
    uint256 public constant BORROW_AMOUNT = 10_000_000; // 10 USDC
    uint256 public constant REPAY_AMOUNT = 10_000_000; // 10 USDC
    uint256 public constant WITHDRAW_AMOUNT = 5_000_000; // 5 USDC
    uint256 public constant SWAP_ETH_AMOUNT = 0.001 ether;
    uint256 public constant SWAP_USDC_AMOUNT = 1_000_000; // 1 USDC
    uint256 public constant MAX_RUNS = 30;

    uint256 public runCount;
    uint256 public lastRunDay;
    bool public disabled;
    bool private locked;

    event DailyRun(uint256 indexed runCount, uint256 indexed day, uint256 ethSwapOut, uint256 usdcSwapOut);
    event Disabled();
    event Rescued(address indexed token, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "only owner");
        _;
    }

    modifier onlyOperator() {
        require(msg.sender == operator, "only operator");
        _;
    }

    modifier nonReentrant() {
        require(!locked, "reentrant");
        locked = true;
        _;
        locked = false;
    }

    constructor(address owner_, address operator_, uint256 durationSeconds) {
        require(owner_ != address(0) && operator_ != address(0), "zero address");
        require(durationSeconds > 0 && durationSeconds <= 31 days, "bad duration");
        owner = owner_;
        operator = operator_;
        expiresAt = block.timestamp + durationSeconds;
    }

    receive() external payable {}

    function disable() external onlyOwner {
        disabled = true;
        emit Disabled();
    }

    /// @notice Owner-only rescue for test assets left in this contract.
    function rescue(address token, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(0)) {
            (bool ok,) = payable(owner).call{value: amount}("");
            require(ok, "eth rescue failed");
        } else {
            require(IERC20(token).transfer(owner, amount), "token rescue failed");
        }
        emit Rescued(token, amount);
    }

    function runDaily(uint256 minOutEthSwap, uint256 minOutUsdcSwap)
        external
        onlyOperator
        nonReentrant
        returns (uint256 ethSwapOut, uint256 usdcSwapOut)
    {
        require(!disabled, "disabled");
        require(block.timestamp <= expiresAt, "expired");
        require(runCount < MAX_RUNS, "max runs");
        uint256 day = block.timestamp / 1 days;
        require(day > lastRunDay, "already ran today");
        require(address(this).balance >= SWAP_ETH_AMOUNT, "need swap ETH");

        // Effects before external calls: one attempt per UTC day, even if a later
        // step reverts the whole transaction and therefore rolls this back.
        lastRunDay = day;
        runCount += 1;

        // 1) Faucet 1 test USDC directly to owner.
        IAaveFaucet(FAUCET).mint(USDC, owner, FAUCET_AMOUNT);

        // 2) Supply 10 USDC on behalf of owner.
        _pullUsdc(SUPPLY_AMOUNT);
        _approveUsdc(POOL, SUPPLY_AMOUNT);
        IAavePool(POOL).supply(USDC, SUPPLY_AMOUNT, owner, 0);

        // 3) Borrow 10 USDC on behalf of owner; proceeds arrive here, forward them.
        IAavePool(POOL).borrow(USDC, BORROW_AMOUNT, 2, 0, owner);
        require(IERC20(USDC).transfer(owner, BORROW_AMOUNT), "borrow forward failed");

        // 4) Repay 10 USDC on behalf of owner.
        _pullUsdc(REPAY_AMOUNT);
        _approveUsdc(POOL, REPAY_AMOUNT);
        IAavePool(POOL).repay(USDC, REPAY_AMOUNT, 2, owner);

        // 5) Withdraw 5 USDC: move exactly 5 aUSDC from owner here, then burn it
        //    through Aave withdraw with proceeds to owner.
        require(IERC20(AUSDC).transferFrom(owner, address(this), WITHDRAW_AMOUNT), "aUSDC pull failed");
        IAavePool(POOL).withdraw(USDC, WITHDRAW_AMOUNT, owner);

        // 6) Swap exactly 0.001 ETH held by this contract to USDC for owner.
        ethSwapOut = ISwapRouter02(ROUTER).exactInputSingle{value: SWAP_ETH_AMOUNT}(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: WETH,
                tokenOut: USDC,
                fee: 3000,
                recipient: owner,
                amountIn: SWAP_ETH_AMOUNT,
                amountOutMinimum: minOutEthSwap,
                sqrtPriceLimitX96: 0
            })
        );

        // 7) Swap exactly 1 USDC pulled from owner to WETH for owner.
        _pullUsdc(SWAP_USDC_AMOUNT);
        _approveUsdc(ROUTER, SWAP_USDC_AMOUNT);
        usdcSwapOut = ISwapRouter02(ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: USDC,
                tokenOut: WETH,
                fee: 3000,
                recipient: owner,
                amountIn: SWAP_USDC_AMOUNT,
                amountOutMinimum: minOutUsdcSwap,
                sqrtPriceLimitX96: 0
            })
        );

        emit DailyRun(runCount, day, ethSwapOut, usdcSwapOut);
    }

    function _pullUsdc(uint256 amount) private {
        require(IERC20(USDC).transferFrom(owner, address(this), amount), "USDC pull failed");
    }

    function _approveUsdc(address spender, uint256 amount) private {
        require(IERC20(USDC).approve(spender, amount), "USDC approve failed");
    }
}
