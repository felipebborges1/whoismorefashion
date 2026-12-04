/**
 * Verificação de CPF / idade.
 *
 * Interface: lookup(cpfDigits) -> Promise<{ found: boolean, name?: string, birthDate?: 'YYYY-MM-DD' }>
 *
 * "stub" -> [STUB DEV] só reconhece CPFs de teste (abaixo). Nada é consultado de verdade.
 * "http" -> provedor real (ex.: Serpro Datavalid, BigDataCorp, idwall). Configure IDENTITY_URL e
 *           IDENTITY_TOKEN e ajuste o mapeamento da resposta em mapResponse().
 */
export const TEST_CPFS = {
  '52998224725': { name: 'MARIA DE TESTE DA SILVA', birthDate: '1996-04-12' },   // adulta
  '11144477735': { name: 'JULIA MENOR DE TESTE', birthDate: '2010-08-30' }        // menor de idade
}

export function stubIdentity() {
  return {
    name: 'stub',
    simulated: true,
    async lookup(cpf) {
      const person = TEST_CPFS[cpf]
      return person ? { found: true, ...person } : { found: false }
    }
  }
}

export function httpIdentity(env) {
  if (!env.IDENTITY_URL || !env.IDENTITY_TOKEN) throw new Error('IDENTITY_PROVIDER=http exige IDENTITY_URL e IDENTITY_TOKEN')
  const mapResponse = data => ({
    found: Boolean(data?.nome || data?.name),
    name: data?.nome || data?.name,
    birthDate: (data?.data_nascimento || data?.birthDate || '').slice(0, 10)
  })
  return {
    name: 'http',
    simulated: false,
    async lookup(cpf) {
      const response = await fetch(env.IDENTITY_URL.replace('{cpf}', cpf), {
        headers: { Authorization: 'Bearer ' + env.IDENTITY_TOKEN, Accept: 'application/json' }
      })
      if (response.status === 404) return { found: false }
      if (!response.ok) throw new Error('Serviço de verificação indisponível. Tente mais tarde.')
      return mapResponse(await response.json())
    }
  }
}

export function createIdentity(config) {
  if (config.identityProvider === 'http') return httpIdentity(config.env)
  // O stub aceita um CPF de teste público: nunca em produção aberta (qualquer pessoa passaria na checagem de 18+).
  if (config.production && !config.sitePassword) {
    throw new Error('CPF stub não é permitido em produção aberta. Configure IDENTITY_PROVIDER=http (ou SITE_PASSWORD para pré-lançamento fechado).')
  }
  return stubIdentity()
}

export function validCpf(value) {
  const cpf = String(value || '').replace(/\D/g, '')
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return null
  const digit = length => {
    let sum = 0
    for (let index = 0; index < length; index++) sum += Number(cpf[index]) * (length + 1 - index)
    const rest = (sum * 10) % 11
    return rest === 10 ? 0 : rest
  }
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]) ? cpf : null
}

export function ageOn(birthDate, today) {
  const [by, bm, bd] = birthDate.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0)
}
