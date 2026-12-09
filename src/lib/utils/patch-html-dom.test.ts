/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { patchHtml, preservePatchedNodeIdentity } from './patch-html-dom';

function patchHtmlDom(container: HTMLElement, html: string): void {
  patchHtml(container, html);
}

function selectSubstring(node: Text, needle: string, backward = false): Selection {
  const start = node.data.indexOf(needle);
  if (start === -1)
    throw new Error(`Substring ${JSON.stringify(needle)} not found in ${node.data}`);
  const end = start + needle.length;
  const selection = window.getSelection();
  if (!selection) throw new Error('Selection unavailable');
  selection.removeAllRanges();
  if (backward && typeof selection.setBaseAndExtent === 'function') {
    selection.setBaseAndExtent(node, end, node, start);
  } else {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    selection.addRange(range);
  }
  return selection;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

describe('patchHtmlDom', () => {
  it('preserves text nodes and active selection when appending text to the streaming paragraph', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<p>Hello world</p>');
    const paragraph = container.querySelector('p')!;
    const textNode = paragraph.firstChild as Text;
    const selection = selectSubstring(textNode, 'Hello');

    patchHtmlDom(container, '<p>Hello world, streaming more tokens</p>');

    expect(container.querySelector('p')).toBe(paragraph);
    expect(paragraph.firstChild).toBe(textNode);
    expect(selection.isCollapsed).toBe(false);
    expect(selection.anchorNode).toBe(textNode);
    expect(selection.focusNode).toBe(textNode);
    expect(selection.toString()).toBe('Hello');
  });

  it('leaves completed sibling paragraphs untouched when new paragraphs stream below', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<p>First paragraph stays stable.</p><p>Second starts</p>');
    const firstParagraph = container.querySelectorAll('p')[0]!;
    const firstText = firstParagraph.firstChild as Text;
    const selection = selectSubstring(firstText, 'paragraph stays');

    patchHtmlDom(
      container,
      '<p>First paragraph stays stable.</p><p>Second starts streaming</p><p>Third arrives</p>',
    );

    expect(container.querySelectorAll('p')[0]).toBe(firstParagraph);
    expect(firstParagraph.firstChild).toBe(firstText);
    expect(selection.isCollapsed).toBe(false);
    expect(selection.toString()).toBe('paragraph stays');
  });

  it('restores selection when inline markdown formatting closes around selected text', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<p>Read **important detail</p>');
    const textNode = container.querySelector('p')!.firstChild as Text;
    const selection = selectSubstring(textNode, 'important');

    patchHtmlDom(container, '<p>Read <strong>important detail</strong> carefully</p>');

    expect(selection.isCollapsed).toBe(false);
    expect(selection.toString()).toBe('important');
    expect(container.querySelector('strong')?.contains(selection.anchorNode)).toBe(true);
  });

  it('preserves selection spanning from outside into a patched container', () => {
    const outside = document.createElement('p');
    outside.textContent = 'Earlier message ';
    const container = document.createElement('div');
    document.body.append(outside, container);

    patchHtmlDom(container, '<p>Streaming **answer</p>');
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(outside.firstChild as Text, 8);
    range.setEnd(container.querySelector('p')!.firstChild as Text, 9);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe('message Streaming');

    patchHtmlDom(container, '<p>Streaming <strong>answer</strong> finished</p>');

    expect(selection.isCollapsed).toBe(false);
    expect(selection.toString()).toBe('message Streaming');
  });

  it('keeps replaced media wrappers untouched when source HTML is unchanged and replaces them on change', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(
      container,
      '<p><img src="workspace-file://ws/chart.png" width="100" height="80"> intro</p>',
    );
    const img = container.querySelector('img')!;
    const frame = document.createElement('span');
    frame.className = 'markdown-image-frame';
    preservePatchedNodeIdentity(img, frame);
    img.replaceWith(frame);
    frame.appendChild(img);

    patchHtmlDom(
      container,
      '<p><img src="workspace-file://ws/chart.png" width="100" height="80"> intro and more</p>',
    );
    expect(container.querySelector('.markdown-image-frame')).toBe(frame);
    expect(container.textContent).toBe(' intro and more');

    patchHtmlDom(
      container,
      '<p><img data-media-unavailable="true" alt="chart"> intro and more</p>',
    );
    expect(container.querySelector('.markdown-image-frame')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('data-media-unavailable')).toBe('true');
  });

  it('replaces modified img nodes instead of mutating attributes so childList observers fire', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    patchHtmlDom(container, '<p><img src="workspace-file://ws/a.png" alt="a"></p>');
    const firstImg = container.querySelector('img')!;

    let childListMutations = 0;
    const observer = new MutationObserver((records) => {
      childListMutations += records.filter((record) => record.type === 'childList').length;
    });
    observer.observe(container, { childList: true, subtree: true });

    patchHtmlDom(container, '<p><img data-media-unavailable="true" alt="a"></p>');
    await Promise.resolve();
    observer.disconnect();

    expect(container.querySelector('img')).not.toBe(firstImg);
    expect(childListMutations).toBeGreaterThan(0);
  });

  it('restores selection spanning across paragraphs when inline formatting closes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<p>First paragraph here.</p>\n<p>Read **important det</p>');
    const paragraphs = container.querySelectorAll('p');
    const firstText = paragraphs[0]!.firstChild as Text;
    const secondText = paragraphs[1]!.firstChild as Text;

    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(firstText, 3);
    range.setEnd(secondText, secondText.data.indexOf('important d') + 'important d'.length);
    selection.removeAllRanges();
    selection.addRange(range);

    patchHtmlDom(
      container,
      '<p>First paragraph here.</p>\n<p>Read <strong>important detail</strong></p>',
    );

    expect(selection.isCollapsed).toBe(false);
    expect(selection.getRangeAt(0).toString()).toContain('st paragraph here.');
    expect(selection.getRangeAt(0).toString()).toContain('Read important');
    expect(container.querySelector('strong')?.contains(selection.focusNode)).toBe(true);
  });

  it('falls back to saved offsets instead of collapsing when selected text includes vanishing markers', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<ul><li><p>beta **bold it</p></li></ul>');
    const textNode = container.querySelector('p')!.firstChild as Text;
    const selection = selectSubstring(textNode, '**bold ');

    patchHtmlDom(container, '<ul><li><p>beta <strong>bold item</strong></p></li></ul>');

    expect(selection.isCollapsed).toBe(false);
    expect(selection.getRangeAt(0).toString()).toBe('bold it');
  });

  it('replaces identity-transferred hosts instead of morphing them into unrelated same-tag elements', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    patchHtmlDom(container, '<p>x <img src="workspace-file://ws/missing.png" alt="i"></p>');
    const img = container.querySelector('img')!;
    const host = document.createElement('span');
    host.className = 'media-unavailable-host';
    preservePatchedNodeIdentity(img, host);
    img.replaceWith(host);

    patchHtmlDom(
      container,
      '<p>x <span class="math-inline">a</span><img src="workspace-file://ws/missing.png" alt="i"></p>',
    );

    const mathSpan = container.querySelector('span.math-inline');
    expect(mathSpan).not.toBeNull();
    expect(mathSpan).not.toBe(host);
    expect(container.contains(host)).toBe(false);
  });

  it('does not disturb selections outside the container', () => {
    const outside = document.createElement('p');
    outside.textContent = 'Outside selection text';
    const container = document.createElement('div');
    document.body.append(outside, container);

    const selection = selectSubstring(outside.firstChild as Text, 'selection');
    patchHtmlDom(container, '<p>Streaming chunk one</p>');
    patchHtmlDom(container, '<p>Streaming chunk one and two</p>');

    expect(selection.anchorNode).toBe(outside.firstChild);
    expect(selection.toString()).toBe('selection');
  });
});
