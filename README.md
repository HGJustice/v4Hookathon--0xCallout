# 0xCallout

## Introduction

0xCallout is a prediction market you can spin up straight from a social media reply. Anyone can call out a claim, open a YES/NO market on it, and let people bet with ETH.

Under the hood, each market is a Uniswap v4 pool with a custom hook that replaces the standard x·y=k curve with LMSR (Logarithmic Market Scoring Rule) pricing. YES and NO prices always add up to 1, so the pool's price reads directly as the crowd's probability that the claim is true.

Built for the Atrium Hookathon (UHI11).

## Links

Live Demo:

Submission Video:

Presentation Slides:

**Hook Contract:**

- [CalloutHook.sol](./contracts/src/Hook/CalloutHook.sol)
- [LMSRLibrary.sol](./contracts/src/Hook/LMSRLibrary.sol)
- [Hook Tests](./contracts/test/Hook/)

**MarketplaceFactory Contract:**

- [IMarketplaceFactory.sol](./contracts/src/Marketplace/IMarketplaceFactory.sol)
- [MarketplaceFactory.sol](./contracts/src/Marketplace/MarketplaceFactory.sol)
- [PoolManagerLogic.sol](./contracts/src/Marketplace/PoolManagerLogic.sol)
- [Errors.sol](./contracts/src/Marketplace/Errors.sol)
- [Marketplace Tests](./contracts/test/Marketplace/)

**ERC20 Contracts:**

- [YesToken.sol](./contracts/src/erc20s/yesToken.sol/)
- [NoToken.sol](./contracts/src/erc20s/noToken.sol/)

## Problems being solved

The first prediction markets any of us took part in were bets between friends as kids: _"I bet you I'll hit that tree over there with this rock."_ At 0xCallout, we want to bring that back, using social media.

We've identified three main problems:

- **You can't bet on the argument in front of you.** Big platforms like Polymarket only list sports, elections and major news. With 0xCallout, any conversation on any topic can become a prediction market.
- **Talk is cheap.** With AI, everyone thinks they're an expert in everything, so arguments go nowhere. Even when two people do want to bet on it, there's no trustless way to hold the money and pay out the winner.
- **Small markets have no liquidity.** Our Uniswap v4 hook replaces the standard price curve with a custom LMSR curve. Every market can be seeded with a tiny amount, always accepts bets, and stays gas efficient, so anyone can spin one up.

## How it works

0xCallout has two ways to start a market: open it yourself, or call someone out.

### 1. Open a market

1. **Create.** Anyone submits a question, a deadline and some ETH. The ETH (minus a small protocol fee) seeds a new Uniswap v4 pool, which has our CalloutHook attached.
2. **Bet.** A bettor sends ETH and picks YES or NO. The factory mints equal YES and NO tokens, then swaps the side they didn't pick through the pool. The bettor keeps only their side.
3. **Price.** CalloutHook replaces Uniswap's standard x·y=k curve with an LMSR curve built for prediction markets. YES and NO prices always add up to 1, so the price reads directly as the crowd's probability.
4. **Propose.** After the deadline, anyone can propose the outcome by paying a small fee.
5. **Dispute (optional).** Anyone who disagrees can dispute it, also for a fee.
6. **Finalise.** Undisputed outcomes are finalised automatically by our Chainlink CRE job. Disputed outcomes are settled by a multisig.
7. **Redeem.** Holders of the winning token redeem it for their share of the pool's ETH.

### 2. Call someone out

1. **Tag the bot.** See someone on Farcaster (X coming soon) larping about something you know? Tag our bot with the question, a deadline and a bet amount. The bot creates an escrow.
2. **First to accept.** The first person to accept picks a side and pays the bet plus a small seed for the future market.
3. **Second to accept.** The second person pays the same bet and takes the other side. This opens a public market straight away, seeded and ready, where anyone can join the argument.
4. **Both sides hold their position.** Each of you receives tokens worth double your bet if you win: your stake plus your opponent's.

From there, it follows the same propose → finalise → redeem flow as any other market.

## Architecture Diagram

<img src="./architecture-diagram.jpg" width="800">

## Tests

We've written 45 tests in Foundry; these are spread between the MarketplaceFactory, CalloutHook and LMSRLibrary.

- **LMSR maths:** Every step of the price curve matches values we worked out by hand in a spreadsheet.
- **The hook:** bets pay out exactly what the LMSR curve predicts, prices move the right way, the pool never overpays, and only our factory can trade through it.
- **Markets:** The full lifecycle works, from creating and betting to proposing, disputing, finalising and redeeming.
- **Callouts:** The escrow flow works end to end, and every way of misusing it is rejected.

## Future Roadmap
