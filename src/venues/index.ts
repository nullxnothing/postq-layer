/**
 * `@postq/layer/venues`: the five launchpads the layer knows, by id, with each
 * one's name, brand colour (measured from its own site), mark, and how its
 * creator fee can reach a coin's holders.
 *
 * The marks in `assets/launchpads` belong to their owners and are included for
 * identifying each pad; they are not covered by this package's licence.
 */
export type VenueId = "pump" | "meteora" | "raydium" | "stonkfun" | "bags";

export type FeeRoute = "on-chain" | "off-chain" | "api";

export type Venue = {
  id: VenueId;
  name: string;
  color: string;
  /** The mark's file, relative to the package root. */
  logo: string;
  /** Ticker limit in UTF-8 bytes. */
  tickerBytes: number;
  /** How the holders' share reaches a distributor. */
  feeRoute: FeeRoute;
  /** One line on that route. */
  feeNote: string;
  /** What this version of the layer builds for the pad. */
  layer: { launch: boolean; claim: boolean };
};

export const VENUES: readonly Venue[] = [
  {
    id: "pump",
    name: "pump.fun",
    color: "#66ff99",
    logo: "assets/launchpads/pumpfun.svg",
    tickerBytes: 13,
    feeRoute: "on-chain",
    feeNote: "pump's fee-sharing config pays the distributor its basis points; the admin is revoked in the same instruction",
    layer: { launch: true, claim: true },
  },
  {
    id: "meteora",
    name: "meteora",
    color: "#f55800",
    logo: "assets/launchpads/meteora.svg",
    tickerBytes: 10,
    feeRoute: "on-chain",
    feeNote: "the DBC config's partner fee claimer is the distributor",
    layer: { launch: false, claim: false },
  },
  {
    id: "raydium",
    name: "raydium",
    color: "#3772ff",
    logo: "assets/launchpads/raydium.svg",
    tickerBytes: 10,
    feeRoute: "on-chain",
    feeNote: "the LaunchLab platform's claim wallet is the distributor",
    layer: { launch: false, claim: false },
  },
  {
    id: "stonkfun",
    name: "stonkfun",
    color: "#69aac1",
    logo: "assets/launchpads/stonkfun.svg",
    tickerBytes: 10,
    feeRoute: "off-chain",
    feeNote: "stonkfun keeps the fee on chain and forwards a share off chain, by its own policy",
    layer: { launch: false, claim: false },
  },
  {
    id: "bags",
    name: "bags",
    color: "#02ff40",
    logo: "assets/launchpads/bags.svg",
    tickerBytes: 10,
    feeRoute: "api",
    feeNote: "Bags' fee-share program names the distributor as a claimer; configs and claims are built through Bags' API",
    layer: { launch: false, claim: false },
  },
];

export const VENUE_IDS: readonly VenueId[] = VENUES.map((venue) => venue.id);

export function venueById(id: VenueId): Venue {
  const venue = VENUES.find((entry) => entry.id === id);
  if (!venue) throw new Error(`unknown venue ${id}`);
  return venue;
}

export const isVenueId = (value: string): value is VenueId => (VENUE_IDS as readonly string[]).includes(value);
