import { expect, test } from '../../../../test/ct-test';
import { resolve } from 'node:path';
import InlineHtmlNoteHarness from './InlineHtmlNoteHarness.svelte';

const source = `
<svg class="diagram-surface" viewBox="0 0 240 80" role="img" aria-label="Activity chart">
  <rect class="diagram-node" x="20" y="40" width="40" height="40"></rect>
  <rect id="bar" class="diagram-node" x="80" y="20" width="40" height="60"></rect>
</svg>
<button id="update">Update chart</button>
<output id="isolation"></output>


<script>
  try {
    void top.document.body;
    document.querySelector('#isolation').textContent = 'Parent accessible';
  } catch (error) {
    document.querySelector('#isolation').textContent = error.name;
  }
  document.querySelector('#update').onclick = () => {
    document.querySelector('#bar').setAttribute('width', '80');
  };
</script>
  `;

test('notes render isolated visuals and preserve edited source through reload', async ({
  mount,
  page,
}, testInfo) => {
  await page.route('**/inline-html-sandbox.html', (route) =>
    route.fulfill({ path: resolve('static/inline-html-sandbox.html'), contentType: 'text/html' }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const markdown = ['\x60\x60\x60ws-block:html', source, '\x60\x60\x60'].join('\n');
  const baseline = await mount(InlineHtmlNoteHarness, {
    props: { markdown, renderAsCode: true },
  });
  const staticEditor = baseline.getByTestId('note-editor');
  await expect(staticEditor.locator('pre')).toContainText('<svg');
  await staticEditor.screenshot({ path: testInfo.outputPath('code-light-390.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await staticEditor.screenshot({ path: testInfo.outputPath('code-dark-390.png') });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await baseline.unmount();

  const component = await mount(InlineHtmlNoteHarness, { props: { markdown } });
  const visual = component
    .frameLocator('iframe[title="Interactive HTML preview"]')
    .frameLocator('iframe');
  await expect(visual.locator('#isolation')).toHaveText('SecurityError');
  await visual.getByRole('button', { name: 'Update chart' }).click();
  await expect(visual.locator('#bar')).toHaveAttribute('width', '80');
  const editor = component.getByTestId('note-editor');
  await editor.screenshot({ path: testInfo.outputPath('note-light-390.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(visual.locator('html')).toHaveClass(/dark/);
  await editor.screenshot({ path: testInfo.outputPath('note-dark-390.png') });

  await component.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Source', exact: true }).click();
  const textarea = component.getByRole('textbox', { name: 'Source' });
  await expect(textarea).toHaveValue(source);
  const edited = source.replace('Update chart', 'Grow chart');
  await textarea.fill(edited);
  await expect(textarea).toBeFocused();
  await component.getByRole('button', { name: 'Save and reload' }).click();
  await expect
    .poll(() => component.getByTestId('saved-markdown').textContent())
    .toBe(markdown.replace(source, edited));
  await expect(visual.getByRole('button', { name: 'Grow chart' })).toBeVisible();
  await component.unmount();

  const windowsSource = source.replaceAll('\n', '\r\n');
  const windowsNote = await mount(InlineHtmlNoteHarness, {
    props: { markdown: markdown.replaceAll('\n', '\r\n') },
  });
  await expect(
    windowsNote
      .frameLocator('iframe[title="Interactive HTML preview"]')
      .frameLocator('iframe')
      .getByRole('button', { name: 'Update chart' }),
  ).toBeVisible();
  await windowsNote.getByRole('button', { name: 'Save and reload' }).click();
  await expect
    .poll(() => windowsNote.getByTestId('saved-markdown').textContent())
    .toBe(markdown.replace(source, windowsSource));
});

test('visuals nested in lists or quotes stay code and keep their source on save', async ({
  mount,
}) => {
  const fence = '\x60\x60\x60';
  const markdown = [
    '- Item',
    '',
    `  ${fence}ws-block:html`,
    '  <button>Listed visual</button>',
    `  ${fence}`,
    '',
    `> ${fence}ws-block:html`,
    '> <button>Quoted visual</button>',
    `> ${fence}`,
  ].join('\n');
  const component = await mount(InlineHtmlNoteHarness, { props: { markdown } });
  const editor = component.getByTestId('note-editor');
  await expect(editor.locator('pre')).toHaveCount(2);
  await expect(editor.locator('iframe')).toHaveCount(0);
  await component.getByRole('button', { name: 'Save and reload' }).click();
  const saved = component.getByTestId('saved-markdown');
  await expect(saved).toContainText('<button>Listed visual</button>');
  await expect(saved).toContainText('<button>Quoted visual</button>');
});
