import { readFileSync } from 'node:fs';

function readStorefrontData(filename, binding) {
  const source = readFileSync(new URL('../dist/' + filename, import.meta.url), 'utf8').trim();
  const equals = source.indexOf('=');
  if (source.slice(0, equals).trim() !== 'const ' + binding || !source.endsWith(';')) {
    throw new Error('Unexpected storefront data format in ' + filename);
  }
  // These storefront scripts declare JSON literals. Parse the data without executing JavaScript.
  return JSON.parse(source.slice(equals + 1, -1));
}

export const shopConfig = readStorefrontData('shop-config.js', 'SHOP_CONFIG');
const policies = readStorefrontData('shop-policies.js', 'SHOP_POLICIES');
const products = readStorefrontData('catalogue.js', 'PRODUCTS');
const pricing = JSON.parse(readFileSync(new URL('../dist/pricing.json', import.meta.url), 'utf8'));
export const categories = [...new Set(products.map(product => product.category))];
export const policyTopics = ['pricing', 'stock', 'enquiries', 'payments', 'delivery', 'account', 'contact'];

function terms(text) {
  return (text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(term => term !== 'fc');
}

const catalogue = products.map(product => ({
  product,
  searchable: new Set(terms([
    product.id, product.name, product.category, product.type, product.club, product.brand,
    product.league, product.season, product.variant, product.era, product.player,
    product.family, product.signature, product.edition, product.tag
  ].join(' ')))
}));

function checkoutEnabled() {
  try {
    return new URL(shopConfig.checkoutUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getShopContext(plan) {
  const topics = new Set(plan.topics.filter(topic => policyTopics.includes(topic)));
  const category = categories.includes(plan.category) ? plan.category : null;
  const queries = plan.queries.map(terms).filter(query => query.length > 0);
  const matches = category || queries.length
    ? catalogue.filter(({ product, searchable }) =>
      (!category || product.category === category) &&
      (!queries.length || queries.some(query => query.every(term => searchable.has(term)))))
    : [];

  const context = { policies: {} };
  for (const topic of topics) context.policies[topic] = policies[topic];
  if (topics.has('contact')) {
    context.policies.contact = 'Use the Contact section in the storefront to reach Valeria.';
    context.contactEmail = shopConfig.contactEmail || undefined;
  }
  if (topics.has('payments')) {
    context.policies.checkout = checkoutEnabled() ? policies.checkoutAvailable : policies.checkoutUnavailable;
    context.paymentPreferences = shopConfig.paymentMethods;
  }
  if (topics.has('pricing')) {
    context.currency = { base: 'USD', usdCny: pricing.usdCny, asOf: pricing.fxAsOf };
  }
  if (category || queries.length) {
    context.catalogueMatches = matches.length;
    context.products = matches.slice(0, 5).map(({ product }) => ({
      name: product.name,
      category: product.category,
      season: product.season,
      variant: product.variant,
      detail: product.detail?.slice(0, 400),
      referenceStatus: product.referenceStatus,
      ...(topics.has('pricing') && {
        priceUsd: Number.isFinite(product.price) ? product.price : null,
        priceKind: product.pricing?.kind
      }),
      ...(topics.has('stock') && { requestedSizes: product.sizes })
    }));
  }
  return context;
}
