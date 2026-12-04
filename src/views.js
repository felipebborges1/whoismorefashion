import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.js'
import { escapeHtml, formatBRL, formatPrize } from './util.js'
import { countEligible } from './profiles.js'

const templates = new Map()
for (const file of readdirSync(path.join(ROOT, 'views'))) {
  if (file.endsWith('.html')) templates.set(file.replace(/\.html$/, ''), readFileSync(path.join(ROOT, 'views', file), 'utf8'))
}

export function render(name, vars) {
  const template = templates.get(name)
  if (!template) throw new Error('template ausente: ' + name)
  return template
    .replace(/\{\{\{(\w+)\}\}\}/g, (_, key) => String(vars[key] ?? ''))
    .replace(/\{\{(\w+)\}\}/g, (_, key) => escapeHtml(vars[key] ?? ''))
}

export async function stateVars(ctx, req, page) {
  const state = req.state
  const client = {
    base: req.base, page, slug: state.slug, uf: state.uf, stateName: state.name, displayName: state.displayName,
    cityShort: state.cityShort, timezone: state.timezone, prizeCents: state.prizeCents, prizeLabel: formatPrize(state.prizeCents)
  }
  return {
    base: req.base,
    baseHref: req.base + '/',
    displayName: state.displayName,
    siteTitle: 'Who is More ' + state.displayName,
    cityShort: state.cityShort,
    stateName: state.name,
    uf: state.uf,
    gtmId: ctx.config.gtmId,
    prize: formatPrize(state.prizeCents),
    priceTop25: formatBRL(ctx.config.prices.top25),
    priceLifetime: formatBRL(ctx.config.prices.lifetime),
    priceBoost: formatBRL(ctx.config.prices.boost),
    boostDuels: ctx.config.plans.boostDuels,
    profileCount: await countEligible(ctx, state.slug),
    clientConfig: JSON.stringify(client).replace(/</g, '\\u003c')
  }
}
