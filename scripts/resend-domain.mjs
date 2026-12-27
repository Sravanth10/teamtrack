import { writeFile, mkdir } from 'node:fs/promises'

async function api(path, { method = 'GET', body, key } = {}) {
  let response
  try {
    response = await fetch(`https://api.resend.com${path}`, {
      method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000)
    })
  } catch { throw new Error('Resend HTTPS connection failed; no credentials were displayed.') }
  if (!response.ok) throw new Error(`Resend API returned HTTP ${response.status}. Check the private setup key and domain permissions.`)
  return response.json()
}

try {
  if (process.argv.includes('--check-connection')) {
    const response = await fetch('https://api.resend.com/domains', { signal: AbortSignal.timeout(10000) })
    console.log(JSON.stringify({ httpsReachable: true, status: response.status, authenticationAttempted: false, emailsSent: 0 }))
  } else {
    const domain = process.env.RESEND_DOMAIN?.trim().toLowerCase()
    const key = process.env.RESEND_SETUP_API_KEY || process.env.RESEND_API_KEY
    if (!domain || domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new Error('Enter the free hostname you actually registered in RESEND_DOMAIN.')
    if (!/^re_[A-Za-z0-9_-]{8,}$/.test(key || '')) throw new Error('Save a full-access Resend setup API key in .private/resend.env; do not paste it in chat.')
    const list = await api('/domains', { key })
    let item = list.data?.find(entry => entry.name?.toLowerCase() === domain)
    if (!item) {
      if (!process.argv.includes('--create')) throw new Error('This hostname has not been added to your Resend account. Run with --create after you register it in FreeDNS.')
      item = await api('/domains', { key, method: 'POST', body: { name: domain, open_tracking: false, click_tracking: false } })
    }
    if (process.argv.includes('--verify')) await api(`/domains/${item.id}/verify`, { key, method: 'POST' })
    const data = await api(`/domains/${item.id}`, { key })
    const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')
    const fqdn = name => name === '@' || !name ? domain : name === domain || name.endsWith(`.${domain}`) ? name : `${name}.${domain}`
    const lines = [
      '# Resend DNS verification records', '', `Hostname: ${domain}`, `Status: ${data.status}`, '',
      'Publish these exact DNS records for your registered hostname in FreeDNS. Do not change records for a domain you do not control. Values below come from your own Resend account; no sample DNS keys are substituted.', '',
      '| Type | Full DNS name | Priority | Value | Status |', '| --- | --- | --- | --- | --- |',
      ...(data.records || []).map(record => `| ${cell(record.type)} | ${cell(fqdn(record.name))} | ${cell(record.priority)} | ${cell(record.value)} | ${cell(record.status)} |`), '',
      'After saving the records, run:', '',
      '`node --env-file=.private/resend.env scripts/resend-domain.mjs --verify`', '',
      'Verification is asynchronous. Run again without flags to check status. Do not enable notifications until the domain status is verified and the test email has reached the intended inbox.', ''
    ]
    await mkdir('.private', { recursive: true })
    await writeFile('.private/Resend-DNS-records.md', lines.join('\n'))
    console.log(JSON.stringify({ domain, status: data.status, records: data.records?.length || 0, recordFile: '.private/Resend-DNS-records.md', emailsSent: 0 }))
  }
} catch (error) {
  const safe = error.message.startsWith('Resend') || error.message.startsWith('Enter ') || error.message.startsWith('Save ') || error.message.startsWith('This hostname')
  console.error(safe ? error.message : 'Resend setup failed. No API key or response body was displayed.')
  process.exitCode = 1
}
