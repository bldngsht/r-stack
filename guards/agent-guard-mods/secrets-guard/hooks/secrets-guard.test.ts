import { expect, test } from 'claude-code/testing'

import { listKeys, missingKeys, readsIn, setKey } from './envfile'
import { isSecretFile, maskKeys, secretCommand } from './secrets'

// Fake keys are assembled at run time so this file never holds a string that looks like a live key.
const fake = {
  anthropic: 'sk-ant-' + 'a1'.repeat(15),
  aws: 'AKIA' + 'B'.repeat(16),
  github: 'ghp_' + 'c'.repeat(36),
  slack: 'xoxb-' + '1234567890-abc',
  google: 'AIza' + 'd'.repeat(35),
  stripe: 'sk_live_' + 'e'.repeat(24),
  resend: 're_' + 'f'.repeat(24),
  jwt: 'eyJ' + 'h'.repeat(30) + '.' + 'eyJ' + 'p'.repeat(30) + '.' + 's'.repeat(20),
  supabase: 'sbp_' + 'a0'.repeat(20),
}
const privateKey = ['-----BEGIN ', 'PRIVATE KEY-----\n', 'not-a-key\n', '-----END ', 'PRIVATE KEY-----'].join('')
const fakePassword = 'fake'.repeat(3)

test('secret files are recognized with either slash, examples are not', () => {
  const secret = ['.env', '/app/.env.local', 'C:\\proj\\.env.production', 'C:/proj/.ENV', '~/.ssh/id_ed25519', 'certs\\server.pem',
    'tls.key', 'store.jks', '/home/me/.aws/credentials', 'config/secrets.yml', 'secret.toml', '.npmrc', 'service-account-prod.json']
  for (const path of secret) expect(isSecretFile(path)).toBe(true)
  const ordinary = ['.env.example', 'C:\\proj\\.env.sample', '.env.template', '.env.dist', '~/.ssh/id_ed25519.pub', 'README.md',
    'src/env.ts', 'keyboard.tsx', 'process.env']
  for (const path of ordinary) expect(isSecretFile(path)).toBe(false)
})

test('commands that would print a secret are stopped', () => {
  expect(secretCommand('cat .env')).toBe('`cat` would print .env')
  expect(secretCommand('git status && grep API_KEY /app/.env.production')).toContain('.env.production')
  expect(secretCommand('ls; tail -5 ~/.ssh/id_rsa')).toContain('id_rsa')
  expect(secretCommand('python app.py < .env')).toContain('would print .env')
  expect(secretCommand('Get-Content C:\\proj\\.env | Select-Object -First 3')).toContain('`Get-Content`')
  expect(secretCommand('echo $(cat .env)')).toContain('`cat`')
  for (const command of ['env', 'printenv', 'export', 'set', 'Get-ChildItem Env:', 'gci env:', 'ls env:', 'dir env:']) {
    expect(secretCommand(command)).toContain('prints every environment variable, keys included')
  }
})

test('ordinary commands pass', () => {
  for (const command of ['cp .env.example .env', 'env NODE_ENV=test npm test', 'git status', 'grep -r "process.env" src',
    'cat README.md', 'ls -la', 'Get-ChildItem src', 'cat <<EOF > notes.md\nhi\nEOF']) {
    expect(secretCommand(command)).toBe(null)
  }
})

test('each key pattern is masked to its first four characters', () => {
  for (const key of Object.values(fake)) {
    const masked = maskKeys(`value: ${key} end`)
    expect(masked).toEqual({ text: `value: ${key.slice(0, 4)}…[masked] end`, count: 1 })
  }
  expect(maskKeys(`before\n${privateKey}\nafter`).text).toBe('before\n[private key masked by secrets-guard]\nafter')
})

test('a secret assignment keeps its name and loses its value', () => {
  const masked = maskKeys(`DB_PASSWORD=${fakePassword}\nSTRIPE_SECRET: "${fakePassword}"\nOPENAI_API_KEY=${fake.anthropic}`)
  expect(masked.text).toBe('DB_PASSWORD=[masked]\nSTRIPE_SECRET: "[masked]"\nOPENAI_API_KEY=sk-a…[masked]')
  expect(masked.count).toBe(3)
})

test('plain text is left alone', () => {
  const text = 'Built 12 mods. tokens used: 4000. const password = getPassword(user); re_run_it\n' +
    'const OPENAI_API_KEY = process.env.OPENAI_API_KEY\nAUTH_TOKEN=$AUTH_TOKEN_FROM_CI\nSECRET_NAME=getSecretName(region)'
  expect(maskKeys(text)).toEqual({ text, count: 0 })
})

test('Claude cannot open or write a .env file', async $ => {
  const read: any = await $.tool.call({ tool: 'Read', file_path: 'C:\\proj\\.env' } as any)
  expect(String(read.deny ?? read.text)).toContain('proj/.env holds secrets, so Claude does not open it')
  const write: any = await $.tool.call({ tool: 'Write', file_path: '/c/proj/.env.local', content: 'A=1' } as any)
  expect(String(write.deny ?? write.text)).toContain('does not write it')
})

test('a key in Bash output comes back masked', async ($, on) => {
  on('tool.call', { tool: 'Bash' }, async () => ({ result: { stdout: `token ${fake.github}`, stderr: '', interrupted: false } }) as any)
  on('ui.toast', async () => ({ value: undefined }) as any)
  const ran: any = await $.tool.call({ tool: 'Bash', command: 'gh auth token' } as any)
  expect(ran.result.stdout).toBe('token ghp_…[masked]')
})

test('a stopped command never runs', async ($, on) => {
  let ran = false
  on('tool.call', { tool: 'Bash' }, async () => ((ran = true), { result: { stdout: '', stderr: '', interrupted: false } }) as any)
  const result: any = await $.tool.call({ tool: 'Bash', command: 'cat .env' } as any)
  expect(String(result.deny ?? result.text)).toBe('secrets-guard stopped this: `cat` would print .env. Nothing was run.')
  expect(ran).toBe(false)
})

// The engine hands fs hooks absolute Windows paths (C:\proj\.env); the fixture keys them as /proj/.env.
const fixturePath = (path: string) => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')

function fixture(on: any, disk: Record<string, string>) {
  on('session.cwd', async () => ({ value: '/proj' }))
  on('fs.exists', async (_$: any, e: any) => ({ value: fixturePath(e.path) in disk }))
  on('fs.read', async (_$: any, e: any) => {
    if (!(fixturePath(e.path) in disk)) throw new Error('missing')
    return { value: disk[fixturePath(e.path)] }
  })
  on('fs.write', async (_$: any, e: any) => ((disk[fixturePath(e.path)] = e.text), { value: undefined }))
  on('fs.list', async (_$: any, e: any) => {
    const folder = fixturePath(e.path)
    const children = new Map<string, 'file' | 'dir'>()
    for (const path of Object.keys(disk).filter(p => p.startsWith(`${folder}/`))) {
      const [head, ...rest] = path.slice(folder.length + 1).split('/')
      children.set(head ?? '', rest.length ? 'dir' : 'file')
    }
    return { value: [...children].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) }
  })
}

test('env_list shows names with lengths and names the keys the code misses', async ($, on) => {
  fixture(on, {
    '/proj/.env': `OPENAI_API_KEY=${fake.anthropic}\nEMPTY=\n`,
    '/proj/.env.example': 'EXAMPLE_ONLY=x\n',
    '/proj/src/app.ts': 'mux(process.env.MUX_TOKEN_ID, process.env.OPENAI_API_KEY, process.env.NODE_ENV)',
    '/proj/node_modules/x.js': 'process.env.IGNORED_KEY',
  })
  const listed: any = await $.tool.call({ tool: 'mcp__secrets-guard__env_list' } as any)
  expect(listed.result).toBe('proj/.env:\nOPENAI_API_KEY  hidden · 37 chars\nEMPTY  empty\n\nRead by the code but not set: MUX_TOKEN_ID')
})

test('env_set writes the key, quotes when needed and never echoes the value', async ($, on) => {
  const disk: Record<string, string> = { '/proj/.env': 'A=1\n' }
  fixture(on, disk)
  const set: any = await $.tool.call({ tool: 'mcp__secrets-guard__env_set', name: 'B', value: 'two words$' } as any)
  expect(set.result).toBe('B is now set in proj/.env (10 chars).')
  expect(disk['/proj/.env']).toBe("A=1\nB='two words$'\n")
  const bad: any = await $.tool.call({ tool: 'mcp__secrets-guard__env_set', name: '1X', value: 'v' } as any)
  expect(bad.result).toContain('not a valid variable name')
})

test('the .env helpers read names, replace lines and spot missing keys', () => {
  expect(listKeys('export A="x y" # note\nB=\n# C=3')).toEqual([{ name: 'A', length: 3 }, { name: 'B', length: 0 }])
  expect(setKey('A=1\r\nB=2\r\n', 'A', 'new')).toBe('A=new\r\nB=2\r\n')
  expect(setKey('', 'A', "it's")).toBe('A="it\'s"\n')
  expect(readsIn("os.environ.get('DB_URL'); os.getenv(\"X\"); Deno.env.get('Y'); import.meta.env.Z").sort()).toEqual(['DB_URL', 'X', 'Y', 'Z'])
  expect(missingKeys(['B', 'A', 'B'], ['A'])).toEqual(['B'])
})
