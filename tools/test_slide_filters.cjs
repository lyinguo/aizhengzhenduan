// Run with an authenticated Playwright page, two projects containing active
// slides and one empty project. The test only reads project data.
const assert = require('node:assert/strict')

module.exports = async function testSlideFilters(page, { first, second, empty }) {
  await page.goto('/console/slides')
  const project = page.locator('select').filter({ has: page.locator('option[value="' + first + '"]') })
  const status = page.locator('select').filter({ has: page.locator('option[value="validating"]') })
  const input = page.getByPlaceholder('按切片名称搜索')
  const rows = page.locator('tbody tr:visible')
  const noMatch = page.getByText('没有符合条件的切片', { exact: true })
  const noSlides = page.getByText('当前项目暂无切片', { exact: true })
  const listPath = id => '/projects/' + id + '/slides'
  const waitList = id => page.waitForResponse(r => new URL(r.url()).pathname.endsWith(listPath(id)))
  async function select(id) {
    const response = waitList(id)
    await project.selectOption(id)
    const result = await response
    assert.equal(result.status(), 200)
    const query = new URL(result.url()).searchParams
    assert.equal(query.has('q'), false)
    assert.equal(query.has('state'), false)
    assert.equal(query.get('offset'), '0')
    assert.equal(await input.inputValue(), '')
    assert.equal(await status.inputValue(), '')
    return result.json()
  }

  await rows.first().waitFor()
  assert.notEqual(await project.inputValue(), empty)
  if (await project.inputValue() !== first) await select(first)
  const searchButton = page.getByRole('button', { name: '搜索', exact: true })
  const checkSearchLayout = async () => {
    const field = await input.boundingBox()
    const button = await searchButton.boundingBox()
    assert.ok(Math.abs(field.x + field.width - button.x) < 1)
    assert.equal(button.height, field.height)
    assert.equal(button.y, field.y)
    assert.equal(await searchButton.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el.lastChild)
      return range.getClientRects().length
    }), 1, 'keep the search caption on one line')
  }
  const originalSize = page.viewportSize()
  if (originalSize) {
    try {
      for (const width of [1280, 1024, 768, 390]) {
        await page.setViewportSize({ width, height: originalSize.height })
        await checkSearchLayout()
      }
    } finally {
      await page.setViewportSize(originalSize)
    }
  }
  await input.fill('  no-match-' + require('node:crypto').randomUUID() + '  ')
  const expected = (await input.inputValue()).trim()
  const clicked = waitList(first)
  await searchButton.click()
  assert.equal(new URL((await clicked).url()).searchParams.get('q'), expected)
  await noMatch.waitFor()
  await input.fill('')
  await rows.first().waitFor()
  const searchMiss = async () => {
    await input.fill('no-match-' + require('node:crypto').randomUUID())
    await input.press('Enter')
    await noMatch.waitFor()
  }
  await searchMiss()
  await input.fill('')
  await rows.first().waitFor()
  await searchMiss()
  const filtered = waitList(first)
  await status.selectOption('failed')
  assert.equal(new URL((await filtered).url()).searchParams.get('state'), 'failed')
  await noMatch.waitFor()
  const data = await select(second)
  await rows.first().waitFor()
  assert.equal(await rows.count(), data.items.length)
  assert.ok((await rows.first().innerText()).includes(data.items[0].id))
  await searchMiss()
  await page.getByRole('button', { name: '清除筛选', exact: true }).click()
  await rows.first().waitFor()
  await select(empty)
  await noSlides.waitFor()
  assert.equal(await noMatch.count(), 0)
  await select(first)
  await rows.first().waitFor()

  // Delay an actual empty-project response until the second project is visible.
  let release, ready
  const hold = new Promise(resolve => { release = resolve })
  const received = new Promise(resolve => { ready = resolve })
  const pattern = '**' + listPath(empty) + '?*'
  const delay = async route => {
    const response = await route.fetch()
    ready()
    await hold
    await route.fulfill({ response })
  }
  await page.route(pattern, delay)
  try {
    await project.selectOption(empty)
    await received
    await select(second)
    await rows.first().waitFor()
    const late = waitList(empty)
    release()
    await (await late).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await project.inputValue(), second)
    assert.equal(await rows.count(), data.items.length)
    assert.equal(await noSlides.count(), 0)
  } finally {
    release()
    await page.unroute(pattern, delay)
  }
}
