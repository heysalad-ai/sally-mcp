/** Storefronts for checkout handoff. Product data still comes from the Kroger API. */
export const KROGER_STOREFRONTS = {
  Ralphs: "https://www.ralphs.com",
  Kroger: "https://www.kroger.com",
  "Fred Meyer": "https://www.fredmeyer.com",
  "King Soopers": "https://www.kingsoopers.com",
  "Harris Teeter": "https://www.harristeeter.com",
  "Fry's": "https://www.frysfood.com",
  QFC: "https://www.qfc.com",
  "Smith's": "https://www.smithsfoodanddrug.com",
  Dillons: "https://www.dillons.com",
  "Food 4 Less": "https://www.food4less.com",
  "Foods Co": "https://www.foodsco.net",
  "City Market": "https://www.citymarket.com",
  "Mariano's": "https://www.marianos.com",
  "Metro Market": "https://www.metromarket.net",
  "Pick 'n Save": "https://www.picknsave.com",
  Bakers: "https://www.bakersplus.com",
  "Baker's": "https://www.bakersplus.com",
  Gerbes: "https://www.gerbes.com",
  JayC: "https://www.jaycfoods.com",
  "Jay C": "https://www.jaycfoods.com",
  "Pay Less": "https://www.pay-less.com",
  "Owen's": "https://www.owensmarket.com",
  Ruler: "https://www.rulerfoods.com",
} as const;

export function canonicalChain(chain: string): string {
  const trimmed = chain.trim();
  const known = Object.keys(KROGER_STOREFRONTS).find(
    (name) => name.toLowerCase() === trimmed.toLowerCase(),
  );
  return known ?? trimmed;
}

export function storefrontFor(chain: string): string | null {
  const known = canonicalChain(chain);
  if (Object.prototype.hasOwnProperty.call(KROGER_STOREFRONTS, known))
    return KROGER_STOREFRONTS[known as keyof typeof KROGER_STOREFRONTS];
  return null;
}

export function checkoutNote(chain: string): string {
  const site = storefrontFor(chain);
  const destination = site
    ? `${site} or in the banner's app`
    : `the ${chain} website or in its app`;
  return `No order was placed and nothing was paid. Review the cart, then check out and pay yourself on ${destination}.`;
}
