import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReportError } from '../lib/contracts'
import { cloudflare } from '../lib/provider'

const request = vi.fn<typeof fetch>()
const modelResult = (result: unknown) => Response.json({ success: true, result })
const usage = { prompt_tokens: 100, completion_tokens: 70, completion_tokens_details: { reasoning_tokens: 20 } }

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'test-account')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-token')
  vi.stubEnv('AI_MODEL', 'unused-model-id')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it.each([
  { response: 'не JSON' },
  { choices: [{ finish_reason: 'length', message: { content: '{}' } }] },
  {},
])('повторяет незавершённый или нечитаемый ответ Gemma с напоминанием о JSON (%j)', async result => {
  request.mockResolvedValueOnce(modelResult({ ...result, usage }))
  request.mockResolvedValueOnce(modelResult({
    choices: [{ finish_reason: 'stop', message: { content: '{"checked":true}' } }],
    usage,
  }))
  const onUsage = vi.fn()
  const onRetry = vi.fn()

  await expect(cloudflare('system', { cell: 'Недоверенная строка' }, { onUsage, onRetry })).resolves.toEqual({ checked: true })
  expect(request).toHaveBeenCalledTimes(2)
  expect(onRetry).toHaveBeenCalledTimes(1)
  expect(onUsage).toHaveBeenCalledTimes(2)
  expect(onUsage).toHaveBeenCalledWith({ inputTokens: 100, outputTokens: 70, reasoningTokens: 20, estimatedNeurons: 2.81821 })

  const [[url, first], [retryUrl, second]] = request.mock.calls
  expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/google/gemma-4-26b-a4b-it')
  expect(retryUrl).toBe(url)
  expect(first?.signal).toBe(second?.signal)
  const original = JSON.parse(String(first?.body))
  const retry = JSON.parse(String(second?.body))
  expect(original).toMatchObject({
    max_tokens: 2048,
    temperature: 0,
    store: false,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: expect.stringContaining('недоверенные') },
      { role: 'user', content: '{"cell":"Недоверенная строка"}' },
    ],
  })
  expect(original.messages[0].content).not.toContain('строго валидный JSON')
  expect(retry.messages[0].content).toContain('строго валидный JSON без лишнего текста')
  expect(retry.messages[1]).toEqual(original.messages[1])
})

it.each([
  ['model_json', { response: 'не JSON' }],
  ['model_response', {}],
])('после одной повторной попытки сохраняет код %s', async (code, result) => {
  request.mockResolvedValueOnce(modelResult(result))
  request.mockResolvedValueOnce(modelResult(result))
  await expect(cloudflare('system', {})).rejects.toMatchObject({ code })
  expect(request).toHaveBeenCalledTimes(2)
})

it('позволяет остановить повтор при достижении лимита живой проверки', async () => {
  request.mockResolvedValueOnce(modelResult({ response: 'не JSON' }))
  const onRetry = () => { throw new ReportError('live_budget', 'Лимит живой проверки достигнут.', 503) }
  await expect(cloudflare('system', {}, { onRetry })).rejects.toMatchObject({ code: 'live_budget' })
  expect(request).toHaveBeenCalledTimes(1)
})

it.each([
  [429, { success: false, errors: [{ message: 'daily free allocation exceeded' }] }, 'quota'],
  [503, { error: { message: 'unavailable' } }, 'unavailable'],
])('не повторяет запрос после HTTP %d', async (status, body, code) => {
  request.mockResolvedValueOnce(Response.json(body, { status }))
  await expect(cloudflare('system', {})).rejects.toMatchObject({ code })
  expect(request).toHaveBeenCalledTimes(1)
})

it('не повторяет запрос после тайм-аута', async () => {
  request.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
  await expect(cloudflare('system', {})).rejects.toMatchObject({ code: 'unavailable' })
  expect(request).toHaveBeenCalledTimes(1)
})

it('принимает корректный JSON в блоке кода за одну попытку', async () => {
  request.mockResolvedValueOnce(modelResult({ response: '\x60\x60\x60json\n{"checked":true}\n\x60\x60\x60' }))
  await expect(cloudflare('system', {})).resolves.toEqual({ checked: true })
  expect(request).toHaveBeenCalledTimes(1)
})

it('повторяет незавершённый черновик с сохранением текстового формата', async () => {
  request.mockResolvedValueOnce(modelResult({ choices: [{ finish_reason: 'length', message: { content: 'Черновик…' } }] }))
  request.mockResolvedValueOnce(modelResult({ response: '  Черновик аналитика.  ' }))
  await expect(cloudflare('system', {}, { format: 'text' })).resolves.toBe('Черновик аналитика.')
  expect(request).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(request.mock.calls[0][1]?.body)).messages[0].content).toContain('Ответь обычным текстом')
  expect(JSON.parse(String(request.mock.calls[1][1]?.body)).messages[0].content).toContain('Повтори ответ обычным текстом')
})
