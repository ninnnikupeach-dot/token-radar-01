/**
 * Token Radar model (radar-2).
 *
 * Universe: pre-token protocols (gecko_id and symbol both null) with
 * tvl_usd >= $5,000,000. Watchlist slugs below the floor are kept.
 * A launch screen then drops protocols that are not waiting on a token of
 * their own. Screened-out protocols get no board row. screened_out counts
 * how many pre-token protocols cleared the floor or the watchlist and then
 * failed that screen. Watchlist members pass the screen by construction.
 *
 * Implied value, calibrated from the snapshot's own token-live books:
 *   implied = round(tvl * base_multiple * growth_multiplier * maturity_multiplier)
 *
 * base_multiple(category) is the median mcap/tvl of token-live peers in that
 * category. Peers need mcap_usd > 0 and tvl_usd > 0; a non-positive ratio is
 * not a usable valuation multiple (this snapshot has a few zeros and one
 * tiny negative print). Fewer than 3 peers, or an unseen category, uses the
 * global median of every usable live ratio. Median, not mean, so one 400x
 * outlier cannot set the category.
 *
 * growth_pct = change_7d ?? 0, in percent.
 * growth_multiplier saturates smoothly inside (0.5, 2.5):
 *   pct >= 0: 1 + 1.5 * tanh(pct / 80)   → approaches 2.5
 *   pct <  0: 1 + 0.5 * tanh(pct / 40)   → approaches 0.5
 *   pct = 0 maps to 1. A hot week lifts the estimate; it cannot explode it.
 *
 * age_days = whole days from listed_at to as_of (UTC), or null when unlisted.
 * maturity_multiplier is an uncertainty discount:
 *   null age → 0.80
 *   otherwise smoothstep from 0.55 at day 0 to 1.00 at day 540, then flat.
 *   t = clamp(age / 540, 0, 1); smooth = t^2 * (3 - 2t)
 *   maturity = 0.55 + 0.45 * smooth
 *
 * Ranking score (separate from implied value):
 *   score = log10(implied_value_usd) + momentum + earliness
 *   momentum = 0.40 * tanh(growth_pct / 30)     // about [-0.40, +0.40]
 *   earliness rewards age < 180 days; see earliness().
 * Sort: score desc, tvl desc, slug asc. Ranks are 1..N.
 *
 * Early set: top 24 board rows with age_days <= 365 (score order).
 * Live set: top 24 token-live protocols by tvl (mcap present, tvl > 0).
 */

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface ModelParts {
  base_multiple: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  age_days: number | null;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: "pre-token";
  age_days: number | null;
  implied_value_usd: number;
  model: ModelParts;
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  score: number;
  on_watchlist: boolean;
  farm_steps: string[];
  model: ModelParts;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface MultipleRow {
  category: string;
  multiple: number;
  peers: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: "radar-2";
  watchlist_size: number;
  board_size: number;
  screened_out: number;
  early_size: number;
  live_size: number;
  protocols_scanned: number;
  rows: RadarRow[];
  live: LiveRow[];
  multiples: MultipleRow[];
}

const MIN_TVL_USD = 5_000_000;
const MIN_CATEGORY_PEERS = 3;
const SCREENED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];
const EARLY_MAX_AGE = 365;
const EARLY_LIMIT = 24;
const LIVE_LIMIT = 24;
const MATURITY_HORIZON = 540;

interface Scored {
  protocol: Protocol;
  age_days: number | null;
  model: ModelParts;
  implied_value_usd: number;
  score: number;
  farm_steps: string[];
}

interface FarmCtx {
  name: string;
  category: string;
  lead: string;
  second: string;
  surface: string;
  band: string;
  tvl: string;
  change: string;
  ageLabel: string;
  multiple: string;
}

export function buildRadar(snapshot: Snapshot): { rows: BoardRow[]; radar: RadarData } {
  const { globalMedian, calibrate } = calibrateMultiples(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  let screenedOut = 0;
  const universe = snapshot.protocols.filter((protocol) => {
    const preToken = protocol.gecko_id == null && protocol.symbol == null;
    if (!preToken) return false;
    const eligible = protocol.tvl_usd >= MIN_TVL_USD || watch.has(protocol.slug);
    if (!eligible) return false;
    if (launchScreened(protocol)) {
      screenedOut += 1;
      return false;
    }
    return true;
  });

  const scored: Scored[] = universe.map((protocol) => {
    const age = ageDays(protocol.listed_at, snapshot.as_of);
    const growthPct = protocol.change_7d ?? 0;
    const { multiple, peers } = calibrate(protocol.category);
    void peers;
    const growth = round6(growthMultiplier(growthPct));
    const maturity = round6(maturityMultiplier(age));
    const implied = Math.round(protocol.tvl_usd * multiple * growth * maturity);
    const model: ModelParts = {
      base_multiple: multiple,
      growth_pct: growthPct,
      growth_multiplier: growth,
      maturity_multiplier: maturity,
      age_days: age,
    };
    const farm_steps = buildFarmSteps(protocol, model, implied);
    return {
      protocol,
      age_days: age,
      model,
      implied_value_usd: implied,
      score: rankScore(implied, growthPct, age),
      farm_steps,
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.protocol.tvl_usd !== a.protocol.tvl_usd) return b.protocol.tvl_usd - a.protocol.tvl_usd;
    if (a.protocol.slug < b.protocol.slug) return -1;
    if (a.protocol.slug > b.protocol.slug) return 1;
    return 0;
  });

  const rows: BoardRow[] = [];
  const radarRows: RadarRow[] = [];
  for (let i = 0; i < scored.length; i++) {
    const item = scored[i];
    const protocol = item.protocol;
    const rank = i + 1;
    rows.push({
      rank,
      slug: protocol.slug,
      name: protocol.name,
      category: protocol.category,
      chains: protocol.chains.slice(),
      tvl_usd: protocol.tvl_usd,
      change_7d: protocol.change_7d,
      mcap_usd: protocol.mcap_usd,
      listed_at: protocol.listed_at,
      gecko_id: protocol.gecko_id,
      symbol: protocol.symbol,
      token_status: "pre-token",
      age_days: item.age_days,
      implied_value_usd: item.implied_value_usd,
      model: item.model,
      farm_steps: item.farm_steps,
    });
    radarRows.push({
      rank,
      slug: protocol.slug,
      name: protocol.name,
      category: protocol.category,
      chains: protocol.chains.slice(),
      tvl_usd: protocol.tvl_usd,
      change_7d: protocol.change_7d,
      age_days: item.age_days,
      implied_value_usd: item.implied_value_usd,
      score: item.score,
      on_watchlist: watch.has(protocol.slug),
      farm_steps: item.farm_steps,
      model: item.model,
    });
  }

  const earlySize = Math.min(
    EARLY_LIMIT,
    scored.filter((item) => item.age_days != null && item.age_days <= EARLY_MAX_AGE).length,
  );

  const live = snapshot.protocols
    .filter((protocol) => protocol.mcap_usd != null && protocol.tvl_usd > 0)
    .slice()
    .sort((a, b) => {
      if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
      if (a.slug < b.slug) return -1;
      if (a.slug > b.slug) return 1;
      return 0;
    })
    .slice(0, LIVE_LIMIT)
    .map((protocol) => ({
      slug: protocol.slug,
      name: protocol.name,
      category: protocol.category,
      chains: protocol.chains.slice(),
      tvl_usd: protocol.tvl_usd,
      mcap_usd: protocol.mcap_usd,
      change_7d: protocol.change_7d,
    }));

  const seen = new Set<string>();
  const multipleRows: MultipleRow[] = [
    { category: "Global", multiple: globalMedian, peers: countUsableLive(snapshot.protocols) },
  ];
  for (const row of rows) {
    const key = row.category ?? "(uncategorized)";
    if (seen.has(key)) continue;
    seen.add(key);
    const found = calibrate(row.category);
    multipleRows.push({ category: key, multiple: found.multiple, peers: found.peers });
  }
  const globalRow = multipleRows[0];
  const rest = multipleRows.slice(1).sort((a, b) => {
    if (b.multiple !== a.multiple) return b.multiple - a.multiple;
    if (a.category < b.category) return -1;
    if (a.category > b.category) return 1;
    return 0;
  });

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: "radar-2",
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    screened_out: screenedOut,
    early_size: earlySize,
    live_size: live.length,
    protocols_scanned: snapshot.protocols.length,
    rows: radarRows,
    live,
    multiples: [globalRow, ...rest],
  };

  return { rows, radar };
}

function calibrateMultiples(protocols: Protocol[]): {
  globalMedian: number;
  calibrate: (category: string | null) => { multiple: number; peers: number };
} {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const protocol of protocols) {
    if (protocol.mcap_usd == null || !(protocol.tvl_usd > 0)) continue;
    const ratio = protocol.mcap_usd / protocol.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const key = protocol.category ?? "(uncategorized)";
    const bucket = ratiosByCategory.get(key);
    if (bucket) bucket.push(ratio);
    else ratiosByCategory.set(key, [ratio]);
  }
  const globalMedian = round6(median(all));
  const cached = new Map<string, { multiple: number; peers: number }>();
  for (const [key, ratios] of ratiosByCategory) {
    const peers = ratios.length;
    const multiple = peers >= MIN_CATEGORY_PEERS ? round6(median(ratios)) : globalMedian;
    cached.set(key, { multiple, peers });
  }
  return {
    globalMedian,
    calibrate(category: string | null) {
      const key = category ?? "(uncategorized)";
      return cached.get(key) ?? { multiple: globalMedian, peers: 0 };
    },
  };
}

function countUsableLive(protocols: Protocol[]): number {
  let n = 0;
  for (const protocol of protocols) {
    if (protocol.mcap_usd == null || !(protocol.tvl_usd > 0)) continue;
    const ratio = protocol.mcap_usd / protocol.tvl_usd;
    if (Number.isFinite(ratio) && ratio > 0) n++;
  }
  return n;
}

function median(values: number[]): number {
  if (values.length === 0) return 1;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function growthMultiplier(growthPct: number): number {
  if (!Number.isFinite(growthPct) || growthPct === 0) return 1;
  if (growthPct > 0) return 1 + 1.5 * Math.tanh(growthPct / 80);
  return 1 + 0.5 * Math.tanh(growthPct / 40);
}

function maturityMultiplier(ageDays: number | null): number {
  if (ageDays == null) return 0.8;
  const t = Math.min(1, Math.max(0, ageDays / MATURITY_HORIZON));
  const smooth = t * t * (3 - 2 * t);
  return 0.55 + 0.45 * smooth;
}

function earliness(ageDays: number | null): number {
  // Smoothstep fade: 0.65 at day 0, still about 0.48 at day 60, then
  // easing through the middle and reaching 0 at day 180. The bonus holds
  // for the first two months, when a pre-token book is actually early,
  // and gives way once it is only young. Unknown age gets 0.10 so a
  // missing listing date is not treated as day 0.
  // t = age/180, smooth = t^2 * (3 - 2t), earliness = 0.65 * (1 - smooth).
  if (ageDays == null) return 0.1;
  if (ageDays >= 180) return 0;
  const t = Math.max(0, ageDays) / 180;
  const faded = t * t * (3 - 2 * t);
  return 0.65 * (1 - faded);
}

function momentum(growthPct: number): number {
  if (!Number.isFinite(growthPct)) return 0;
  return 0.4 * Math.tanh(growthPct / 30);
}

function rankScore(implied: number, growthPct: number, ageDays: number | null): number {
  const size = Math.log10(Math.max(implied, 1));
  return round6(size + momentum(growthPct) + earliness(ageDays));
}

function launchScreened(protocol: Protocol): boolean {
  if (protocol.category != null && SCREENED_CATEGORIES.has(protocol.category)) return true;
  const name = protocol.name;
  if (VERSION_MARKER.test(name)) return true;
  if (PRODUCT_WORD.test(name)) return true;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (name.startsWith(prefix)) return true;
  }
  return false;
}

function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt == null || listedAt === "") return null;
  const listedMs = Date.parse(`${listedAt}T00:00:00Z`);
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(listedMs) || !Number.isFinite(asOfMs)) return null;
  return Math.round((asOfMs - listedMs) / 86_400_000);
}

function round6(n: number): number {
  const rounded = Math.round(n * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function buildFarmSteps(protocol: Protocol, model: ModelParts, implied: number): string[] {
  const ctx = farmContext(protocol, model, implied);
  const play = playbook(protocol.category);
  const steps = play(ctx);
  const change = protocol.change_7d ?? 0;
  const extras: string[] = [];
  if (model.age_days != null && model.age_days < 180) extras.push(youthStep(ctx));
  if (Math.abs(change) >= 15) extras.push(momentumStep(ctx));
  if (protocol.chains.length >= 3) extras.push(crossChainStep(ctx));
  for (const extra of extras.slice(0, 2)) steps.push(extra);
  steps.push(launchStep(ctx));
  if (steps.length < 5 || steps.length > 7) {
    throw new Error(`${protocol.slug} produced ${steps.length} farm steps`);
  }
  return steps;
}

function farmContext(protocol: Protocol, model: ModelParts, implied: number): FarmCtx {
  const chains = protocol.chains;
  const lead = chains[0] ?? "its home chain";
  const second = chains[1] ?? lead;
  let surface = lead;
  if (chains.length === 2) surface = `${chains[0]} and ${chains[1]}`;
  else if (chains.length > 2) surface = `${chains[0]}, ${chains[1]}, plus ${chains.length - 2} more chains`;
  const age = model.age_days;
  const ageLabel = age == null ? "an unknown time" : age === 1 ? "1 day" : `${age} days`;
  return {
    name: protocol.name,
    category: protocol.category ?? "Uncategorized",
    lead,
    second,
    surface,
    band: capitalBand(protocol.tvl_usd),
    tvl: usd(protocol.tvl_usd),
    change: signedPct(protocol.change_7d ?? 0),
    ageLabel,
    multiple: `${model.base_multiple.toFixed(2)}x`,
  };
  void implied;
}

function capitalBand(tvl: number): string {
  const low = niceUsd(clamp(tvl * 0.000015, 400, 40_000));
  const high = niceUsd(clamp(tvl * 0.00006, 1_600, 160_000));
  return `${usd(Math.min(low, high))} to ${usd(Math.max(low, high))}`;
}

function niceUsd(n: number): number {
  if (n >= 10_000) return Math.round(n / 500) * 500;
  if (n >= 1_000) return Math.round(n / 100) * 100;
  return Math.round(n / 50) * 50;
}

function clamp(n: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, n));
}

function usd(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

function signedPct(n: number): string {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

function step(text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length < 20 || cleaned.length > 600) {
    throw new Error(`farm step length ${cleaned.length}: ${cleaned}`);
  }
  return cleaned;
}

function playbook(category: string | null): (ctx: FarmCtx) => string[] {
  const cat = category ?? "";
  if (/restak|risk curator|\bcurators?\b/i.test(cat)) return restakeSteps;
  if (/liquid staking|staking pool|\bstaking\b/i.test(cat)) return stakeSteps;
  if (/perp|derivati|option/i.test(cat)) return perpSteps;
  if (/dex|liquidity manager/i.test(cat)) return dexSteps;
  if (/lend|\bcdp\b/i.test(cat)) return lendSteps;
  if (/bridge/i.test(cat)) return bridgeSteps;
  if (/yield|\bfarm/i.test(cat)) return yieldSteps;
  if (/\brwa\b|real world/i.test(cat)) return rwaSteps;
  if (/\bcex\b|cedefi/i.test(cat)) return cexSteps;
  return genericSteps;
}

function dexSteps(c: FarmCtx): string[] {
  return [
    step(`Map ${c.name} pools on ${c.surface} for 3 days before adding size, set aside a ${c.band} risk budget, and watch which fee tiers actually hold the ${c.tvl} TVL through the ${c.change} 7-day change.`),
    step(`Deposit ${c.band} into the deepest fee pool on ${c.lead} and leave it in range for 14 days, watching fee APR, time-in-range, and whether that pool still anchors the ${c.tvl} book.`),
    step(`Split a second ${c.band} clip into one other ${c.name} pool on ${c.lead} that you can exit in a single transaction, and check price divergence every 7 days.`),
    step(`Review ${c.name} once a week on ${c.lead}: compare fees with impermanent loss on the ${c.band} position, and cut size if the ${c.change} TVL change is a volume drought. The category multiple in force is ${c.multiple}.`),
  ];
}

function lendSteps(c: FarmCtx): string[] {
  return [
    step(`Supply ${c.band} of the deepest stable asset to ${c.name} on ${c.lead} for a 21-day trial, and watch supply APR, utilization, and the ${c.change} 7-day TVL change against the ${c.tvl} book.`),
    step(`Borrow at most one third of the ${c.band} collateral on ${c.lead} for 14 days, check the health factor once a day, and watch oracle prints versus the ${c.tvl} market.`),
    step(`Repeat the supply on ${c.surface} only where ${c.name} lists the same asset, over a 7-day window, and watch the rate gap against the ${c.lead} book.`),
    step(`Review ${c.name} every Monday on ${c.lead}: if utilization stays pinned and TVL is still ${c.change}, shrink the ${c.band} supply. The category multiple in force is ${c.multiple}.`),
  ];
}

function bridgeSteps(c: FarmCtx): string[] {
  return [
    step(`Bridge a ${c.band} test ticket through ${c.name} from ${c.lead} toward ${c.second}, wait 1 full day, and watch message latency, fees, and whether the ${c.tvl} liquidity is still quotable on both sides.`),
    step(`Reverse that same ${c.band} ticket back to ${c.lead} within 3 days, and watch the return path, refund behavior, and any delay against the ${c.change} 7-day TVL change.`),
    step(`Leave ${c.band} parked as ${c.name} inventory on ${c.lead} for 14 days where the product allows it, and watch depth plus stuck-message counts against the ${c.tvl} book.`),
    step(`Review ${c.name} every 7 days across ${c.surface}: pause new tickets if latency spikes or the ${c.change} move is a one-chain drain. The category multiple in force is ${c.multiple}.`),
  ];
}

function yieldSteps(c: FarmCtx): string[] {
  return [
    step(`Deposit ${c.band} into the flagship ${c.name} vault on ${c.lead} for 21 days, and watch share price, reported APR, and the ${c.change} TVL change versus the ${c.tvl} book.`),
    step(`Read ${c.name} strategy weights on ${c.lead} at day 7 and again at day 21, and watch whether the ${c.band} position is concentrated in a single downstream venue.`),
    step(`Harvest on the cadence ${c.name} itself uses for at least two cycles on ${c.lead}, and watch realized yield versus the headline rate and the ${c.tvl} base.`),
    step(`Review ${c.name} weekly across ${c.surface} and withdraw the ${c.band} clip if share price stalls while TVL still prints ${c.change}. The category multiple in force is ${c.multiple}.`),
  ];
}

function stakeSteps(c: FarmCtx): string[] {
  return [
    step(`Stake ${c.band} into ${c.name} on ${c.lead} for 28 days, take the liquid receipt, and watch the exchange rate, the peg, and the ${c.tvl} staked book.`),
    step(`Hold that receipt unstaked in a wallet on ${c.lead} for the first 7 days, and watch exit depth plus the ${c.change} 7-day TVL change before you loop it.`),
    step(`Exit and re-enter one ${c.band} slice during the 28 days on ${c.surface}, time the unbond or instant-exit quote, and watch slippage versus the peg.`),
    step(`Review ${c.name} every week on ${c.lead}: cut the ${c.band} stake if the receipt discounts or the ${c.change} TVL move is not explained by rewards. The category multiple in force is ${c.multiple}.`),
  ];
}

function restakeSteps(c: FarmCtx): string[] {
  return [
    step(`Allocate ${c.band} into one ${c.name} curator or operator set on ${c.lead} for 21 days, and watch slash terms, operator concentration, and the ${c.tvl} curated book.`),
    step(`Keep a second ${c.band} slice unallocated on ${c.lead} for 14 days as dry powder, and watch whether the ${c.change} TVL change is new deposits or a mark.`),
    step(`Re-read the ${c.name} mandate on ${c.lead} at day 7 and day 21, and watch drift versus the ${c.tvl} book you sized the position against.`),
    step(`Review ${c.name} weekly across ${c.surface}: pull the ${c.band} allocation if one operator dominates or the ${c.change} move has no matching inflow. The category multiple in force is ${c.multiple}.`),
  ];
}

function rwaSteps(c: FarmCtx): string[] {
  return [
    step(`Subscribe ${c.band} to the most liquid ${c.name} sleeve on ${c.lead} for one 30-day reporting cycle, and watch NAV, attestation dates, and the ${c.tvl} asset book.`),
    step(`Confirm redemption terms on ${c.lead} before those 30 days end, and watch the window, fees, and whether the ${c.change} 7-day TVL change matches real subscriptions.`),
    step(`Park the ${c.band} receipt only where ${c.name} documents an on-chain claim across ${c.surface}, and check claim status every 7 days.`),
    step(`Review ${c.name} at each attestation on ${c.lead}: stop adding to the ${c.band} subscription if NAV goes stale or TVL prints ${c.change} without a report. The category multiple in force is ${c.multiple}.`),
  ];
}

function perpSteps(c: FarmCtx): string[] {
  return [
    step(`Fund ${c.band} of margin on ${c.name} on ${c.lead} and run a 7-day hedged test, watching funding, open interest, and the ${c.tvl} margin book.`),
    step(`Cut leverage so a 10% adverse move on ${c.lead} cannot exhaust the ${c.band} margin, check the liquidation price daily for those 7 days, and watch the ${c.change} TVL change.`),
    step(`Place one reduce-only exit on ${c.lead} during the test week, and watch slippage and insurance-fund prints versus the ${c.tvl} book.`),
    step(`Review ${c.name} every week across ${c.surface}: stand down if funding stays one-sided or the ${c.change} TVL move is leverage rather than new margin. The category multiple in force is ${c.multiple}.`),
  ];
}

function cexSteps(c: FarmCtx): string[] {
  return [
    step(`Place a ${c.band} working balance on ${c.name} only where withdrawals to ${c.lead} are open, leave it 7 days, and watch withdrawal time, fees, and the ${c.tvl} reserve figure.`),
    step(`Move ${c.band} in and back out once via ${c.lead} during that week, and watch credit lag, deposit confirmations, and the ${c.change} 7-day reserve change.`),
    step(`Keep the rest of the ${c.band} band off-venue on ${c.lead} for 14 days so a halt cannot trap the whole scout, and check the status page each day.`),
    step(`Review ${c.name} every 7 days: if reserves print ${c.change} or withdrawals toward ${c.surface} slow, pull the ${c.band} balance back on-chain. The category multiple in force is ${c.multiple}.`),
  ];
}

function genericSteps(c: FarmCtx): string[] {
  return [
    step(`Open ${c.name} on ${c.lead} and put ${c.band} into its main ${c.category} surface for 14 days, watching the ${c.tvl} TVL and the ${c.change} 7-day change.`),
    step(`Repeat a half-size ${c.band} action on ${c.surface} after day 7, and watch whether fills, fees, and liquidity match the ${c.lead} book.`),
    step(`Log the ${c.name} position once a week for 21 days on ${c.lead}: principal, fees, and what the ${c.category} product says is at risk, against the ${c.tvl} base.`),
    step(`Review ${c.name} every 7 days across ${c.surface} and remove the ${c.band} clip if the ${c.category} product stops matching the ${c.change} TVL print. The category multiple in force is ${c.multiple}.`),
  ];
}

function youthStep(c: FarmCtx): string {
  return step(`Cap the live clip at the low end of ${c.band} for the first 30 days, because ${c.name} has only been listed ${c.ageLabel} on ${c.lead}, and watch admin keys, upgrade notices, and the ${c.tvl} TVL each week.`);
}

function momentumStep(c: FarmCtx): string {
  return step(`Resize the ${c.band} clip by a quarter if the ${c.change} 7-day TVL move on ${c.lead} is still in force after 5 days, and watch whether ${c.name} flow and the ${c.tvl} book confirm the move or fade it.`);
}

function crossChainStep(c: FarmCtx): string {
  return step(`Rotate one ${c.band} slice from ${c.lead} to ${c.second} for 10 days and then back, and watch transfer cost, quote gaps, and whether ${c.name} liquidity on ${c.surface} still supports the ${c.tvl} book.`);
}

function launchStep(c: FarmCtx): string {
  return step(`Watch ${c.name} official docs, governance forum, and announcement channel every day for a token generation event, keep the ${c.band} principal out of new long locks on ${c.lead} during a 21-day claim window, and open a claim only after the contract address is repeated on two official channels.`);
}
