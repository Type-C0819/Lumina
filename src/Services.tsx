import { Select } from './Select'
import { useState } from 'react'
import {
  Box,
  Cable,
  Check,
  CircleCheck,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  LockKeyhole,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SquarePen,
  Trash2,
  Waypoints,
  X,
} from 'lucide-react'
import { api, errorText, Modal, useGallery } from './core'
import './services.css'

type Provider = {
  base_url: string
  model: string
  protocol: 'novelai' | 'openai'
  response_format: 'auto' | 'b64_json' | 'url'
  api_key_configured: boolean
}
type Profile = Provider & { id: string; name: string; models: string[] }
export type GeneratorConfig = Provider & { active?: string; profiles?: Profile[] }
export const emptyConfig: Provider = {
  protocol: 'openai',
  base_url: '',
  model: '',
  api_key_configured: false,
  response_format: 'auto',
}
const defaultNai = 'https://nai.langbai.cc'
export const modelName = (id: string) =>
  id.replace(
    /^nai-diffusion-(\d+)(?:-(\d+))?(.*)$/,
    (_, major, minor, suffix) =>
      `NovelAI Diffusion V${major}${minor ? '.' + minor : ''}${suffix.replace(/-(\w)/g, (_: string, c: string) => ' ' + c.toUpperCase())}`
  )

export function Services({
  config,
  close,
  update,
}: {
  config: GeneratorConfig
  close: () => void
  update: (next: GeneratorConfig) => void
}) {
  const { notify } = useGallery()
  const profiles = config.profiles ?? [{ ...config, id: 'default', name: '默认服务', models: [] }]
  const [draft, set] = useState<Profile>(profiles.find((p) => p.id === config.active) ?? profiles[0])
  const [secret, key] = useState('')
  const [show, reveal] = useState(false)
  const [clear, discard] = useState(false)
  const [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [tested, mark] = useState(false),
    [query, search] = useState(''),
    [manual, custom] = useState(!draft.models.includes(draft.model))
  const novel = draft.protocol === 'novelai'
  function load(p: Profile) {
    set(p)
    key('')
    reveal(false)
    discard(false)
    mark(false)
    fail('')
    search('')
    custom(!p.models.includes(p.model))
  }
  function reset(change: Partial<Profile>) {
    if (change.base_url !== undefined && change.base_url !== draft.base_url) {
      key('')
      reveal(false)
    }
    set({ ...draft, models: [], ...change })
    mark(false)
    fail('')
    custom(true)
  }
  const body = { ...draft, profile_id: draft.id, api_key: secret, clear_key: clear }
  async function run(action: 'remove' | 'save' | 'test') {
    if (busy) return
    if (action === 'remove' && !confirm(`删除服务「${draft.name}」及其密钥？此操作立即生效。`)) return
    lock(true)
    fail('')
    try {
      if (action === 'test') {
        mark(false)
        const { models } = await api<{ models: string[] }>('generator/models', body)
        const ids = models.filter((m) => m.length <= 256).slice(0, 1000)
        set({
          ...draft,
          models: ids,
          model: ids.includes(draft.model) ? draft.model : ids[0] || draft.model,
        })
        custom(!ids.length)
        search('')
        mark(true)
      } else {
        if (action === 'save' && !draft.name.trim()) throw Error('请填写服务名称')
        const next =
          action === 'remove'
            ? await api<GeneratorConfig>(`generator/profiles/${draft.id}`, undefined, 'DELETE')
            : await api<GeneratorConfig>('generator/config', body)
        update(next)
        close()
        notify(action === 'remove' ? '已删除服务' : '已保存并切换服务')
      }
    } catch (e) {
      fail(errorText(e))
    } finally {
      lock(false)
    }
  }
  const results = draft.models.filter((m) =>
    (modelName(m) + ' ' + m).toLowerCase().includes(query.trim().toLowerCase())
  )
  return (
    <Modal cls="studio-config-backdrop" close={() => !busy && close()} label="配置图片服务">
      <div className="service-sheet">
        <header>
          <span>
            <Cable />
          </span>
          <h2>生图服务配置</h2>
          <button aria-label="关闭" disabled={busy} className="icon" onClick={close}>
            <X />
          </button>
        </header>
        <fieldset disabled={busy}>
          <div className="profile-bar">
            <Select
              label="编辑服务"
              value={draft.id}
              disabled={busy}
              options={[
                ...profiles.map((p) => ({
                  value: p.id,
                  label: p.name + (config.active === p.id ? ' · 使用中' : ''),
                })),
                ...(draft.id === 'new' ? [{ value: 'new', label: '新服务' }] : []),
              ]}
              onChange={(id) => {
                const profile = profiles.find((p) => p.id === id)
                if (profile) load(profile)
              }}
            />
            <input
              aria-label="服务名称"
              placeholder="服务名称"
              maxLength={80}
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
            <button onClick={() => load({ ...emptyConfig, id: 'new', name: '', models: [] })}>
              <Plus />
              新增服务
            </button>
            <button
              disabled={draft.id === 'new'}
              aria-label="删除服务"
              title="删除服务"
              onClick={() => run('remove')}
            >
              <Trash2 />
            </button>
          </div>
          <div className="svc-columns">
            <section className="svc-fields">
              <h3>服务连接</h3>
              <div className="svc-options">
                {(['novelai', 'openai'] as const).map((p) => (
                  <button
                    key={p}
                    aria-pressed={p === draft.protocol}
                    onClick={() => {
                      if (p !== draft.protocol) {
                        key('')
                        reset({ protocol: p, model: '', base_url: p === 'novelai' ? defaultNai : '' })
                      }
                    }}
                  >
                    <b>{p === 'novelai' ? 'N' : <Waypoints />}</b>
                    {p === 'novelai' ? 'NovelAI 中转' : 'OpenAI 兼容'}
                    {draft.protocol === p && <Check />}
                  </button>
                ))}
              </div>
              <div className="svc-label">
                <label htmlFor="svc-url">服务地址</label>
                {novel && (
                  <button onClick={() => reset({ base_url: defaultNai })}>
                    <RotateCcw />
                    恢复默认
                  </button>
                )}
              </div>
              <div className="svc-input">
                <Globe />
                <input
                  id="svc-url"
                  value={draft.base_url}
                  maxLength={2000}
                  onChange={(e) => reset({ base_url: e.target.value })}
                  placeholder="https://your-provider.example/v1"
                />
              </div>
              <div className="svc-label">
                <label htmlFor="svc-key">API Key</label>
                {draft.api_key_configured && (
                  <button
                    onClick={() => {
                      key('')
                      discard(!clear)
                      reset({})
                    }}
                  >
                    <Trash2 />
                    {clear ? '撤销清除' : '清除密钥'}
                  </button>
                )}
              </div>
              <div className="studio-secret-row svc-input">
                <KeyRound />
                <input
                  id="svc-key"
                  autoComplete="new-password"
                  type={show ? 'text' : 'password'}
                  maxLength={4096}
                  value={secret}
                  placeholder={
                    clear
                      ? '保存时清除密钥'
                      : draft.api_key_configured
                        ? '••••••••••••••••　留空沿用'
                        : '粘贴 API Key'
                  }
                  onChange={(e) => {
                    key(e.target.value)
                    discard(false)
                    reset({})
                  }}
                />
                <button aria-label={show ? '隐藏密钥' : '显示输入的密钥'} onClick={() => reveal(!show)}>
                  {show ? <EyeOff /> : <Eye />}
                </button>
              </div>
              <small>
                <LockKeyhole />
                Windows 下由当前用户加密保存，切换地址需重新输入
              </small>
              <div className="svc-test">
                <button onClick={() => run('test')}>
                  <RefreshCw className={busy ? 'spin' : ''} />
                  测试连接
                </button>
                {tested && (
                  <span>
                    <CircleCheck />
                    连接成功 · 已读取 {draft.models.length} 个模型
                  </span>
                )}
              </div>
            </section>
            <section>
              <div className="svc-label">
                <h3>选择模型</h3>
                {draft.models.length > 0 && (
                  <button onClick={() => custom(!manual)}>
                    <SquarePen />
                    {manual ? '返回列表' : '手动输入 ID'}
                  </button>
                )}
              </div>
              {manual ? (
                <>
                  <input
                    aria-label="模型 ID"
                    maxLength={256}
                    value={draft.model}
                    placeholder="输入模型 ID"
                    onChange={(e) => set({ ...draft, model: e.target.value })}
                  />
                  <p>可直接填写服务商提供的 ID，或测试连接后从列表中选择。</p>
                </>
              ) : (
                <>
                  <div className="svc-input">
                    <Search />
                    <input
                      aria-label="搜索模型"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                      placeholder="搜索模型名称或 ID"
                    />
                  </div>
                  <div className="svc-models">
                    {results.map((m) => (
                      <button
                        key={m}
                        aria-pressed={m === draft.model}
                        onClick={() => set({ ...draft, model: m })}
                      >
                        <Box />
                        <span>
                          {modelName(m)}
                          {m !== modelName(m) && <small>{m}</small>}
                        </span>
                        <i>{m === draft.model && <Check />}</i>
                      </button>
                    ))}
                    {!results.length && <p>无匹配模型，可手动输入 ID。</p>}
                  </div>
                </>
              )}
            </section>
          </div>
        </fieldset>
        <footer>
          <span role="status" className={error ? 'svc-error' : ''}>
            <Info />
            {error || '测试只读取模型，不生成图片或保存更改。保存后将使用此服务。'}
          </span>
          <button className="soft" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy} onClick={() => run('save')}>
            <Check />
            保存配置
          </button>
        </footer>
      </div>
    </Modal>
  )
}
