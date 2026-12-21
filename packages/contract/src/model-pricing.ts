import { z } from 'zod';

export const pricingSpeeds = ['standard', 'fast', 'ultrafast'] as const;
export const pricingMetrics = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export const tokenPriceSchema = z.string().regex(/^\d+(?:\.\d+)?$/, 'Expected a decimal string');
export const pricingBandSchema = z.strictObject({
  minInputTokensInclusive: z.number().int().nonnegative(),
  input: tokenPriceSchema.optional(),
  output: tokenPriceSchema.optional(),
  cacheRead: tokenPriceSchema.optional(),
  cacheWrite: tokenPriceSchema.optional(),
});
const bandsSchema = z.array(pricingBandSchema).min(1).refine(bands =>
  bands.every((band, index) => index === 0 || band.minInputTokensInclusive > bands[index - 1]!.minInputTokensInclusive)
    && bands.some(band => pricingMetrics.some(metric => band[metric] !== undefined)),
  'Expected ordered bands with distinct lower bounds and at least one price');
const speedsSchema = z.enum(pricingSpeeds);
export const modelPricingSchema = z.partialRecord(speedsSchema, bandsSchema);
export type ModelPricing = z.infer<typeof modelPricingSchema>;
export type PricingBand = z.infer<typeof pricingBandSchema>;
export const vercelPricingSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.literal('vercel'),
  fetchedAt: z.iso.datetime(),
  models: z.record(z.string(), modelPricingSchema),
});
export type VercelPricingSnapshot = z.infer<typeof vercelPricingSnapshotSchema>;
export const resolvedModelPricingSchema = z.partialRecord(speedsSchema, z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('user'), fetchedAt: z.null(), bands: bandsSchema }),
  z.strictObject({ source: z.literal('vercel'), fetchedAt: z.iso.datetime(), bands: bandsSchema }),
]));
export type ResolvedModelPricing = z.infer<typeof resolvedModelPricingSchema>;

/** One published or registered schedule owns every band and price component for a speed. */
export function resolveModelPricing(registered: ModelPricing | undefined, snapshot: VercelPricingSnapshot | undefined,
  gatewayModelId: string | undefined): ResolvedModelPricing {
  const published = snapshot && gatewayModelId && Object.hasOwn(snapshot.models, gatewayModelId)
    ? snapshot.models[gatewayModelId] : undefined;
  const prices: ResolvedModelPricing = {};
  for (const speed of pricingSpeeds) {
    const user = registered?.[speed];
    const gateway = published?.[speed];
    if (user) prices[speed] = { source: 'user', fetchedAt: null, bands: user };
    else if (gateway) prices[speed] = { source: 'vercel', fetchedAt: snapshot!.fetchedAt, bands: gateway };
  }
  return prices;
}
