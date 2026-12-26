// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { findReplayBlockers, type Rect } from '../../../src/recorder/dom/blockers';

const view = { width: 1280, height: 720 };
const rects = new Map<Element, Rect>();
const rectOf = (el: Element): Rect => rects.get(el) ?? { x: 0, y: 0, width: 0, height: 0 };
const put = <T extends Element>(el: T, r: Partial<Rect>): T => {
  rects.set(el, { x: 10, y: 10, width: 300, height: 200, ...r });
  document.body.append(el);
  return el;
};
const run = () => findReplayBlockers(document, view, rectOf);

beforeEach(() => {
  document.body.innerHTML = '';
  rects.clear();
});

describe('findReplayBlockers', () => {
  it('a visible 300x200 canvas is a blocker', () => {
    put(document.createElement('canvas'), {});
    expect(run().reasons).toEqual(['canvas']);
  });

  it('a 10x10 canvas is ignored', () => {
    put(document.createElement('canvas'), { width: 10, height: 10 });
    expect(run().reasons).toEqual([]);
  });

  it('a canvas outside the view is ignored', () => {
    put(document.createElement('canvas'), { y: 900 });
    expect(run().reasons).toEqual([]);
  });

  it('a visible cross-origin iframe of 400x300 is a blocker', () => {
    const f = document.createElement('iframe');
    f.setAttribute('src', 'https://other.example/widget');
    put(f, { width: 400, height: 300 });
    expect(run().reasons).toEqual(['iframe-cross-origin']);
  });

  it('a hidden or 1x1 cross-origin iframe is ignored', () => {
    const a = document.createElement('iframe');
    a.setAttribute('src', 'https://other.example/pixel');
    put(a, { width: 1, height: 1 });
    const b = document.createElement('iframe');
    b.setAttribute('src', 'https://other.example/hidden');
    put(b, { width: 0, height: 0 });
    expect(run().reasons).toEqual([]);
  });

  it('a same-origin iframe is not a blocker', () => {
    const f = document.createElement('iframe');
    f.setAttribute('src', '/inner.html');
    put(f, { width: 400, height: 300 });
    expect(run().reasons).toEqual([]);
  });

  it('a visible video with a src is a blocker, a video without a source is not', () => {
    const withSrc = document.createElement('video');
    withSrc.setAttribute('src', 'movie.mp4');
    put(withSrc, {});
    expect(run().reasons).toEqual(['media']);
    document.body.innerHTML = '';
    put(document.createElement('video'), {});
    expect(run().reasons).toEqual([]);
  });

  it('a visible blob: image is a blocker', () => {
    const img = document.createElement('img');
    img.setAttribute('src', 'blob:http://localhost/abc');
    Object.defineProperty(img, 'currentSrc', { value: 'blob:http://localhost/abc' });
    put(img, { width: 100, height: 100 });
    expect(run().reasons).toEqual(['blob-image']);
  });

  it('visibleImageUrls lists only images in view and at least 32x32', () => {
    const mk = (url: string, r: Partial<Rect>) => {
      const img = document.createElement('img');
      Object.defineProperty(img, 'currentSrc', { value: url });
      put(img, r);
    };
    mk('https://x/big.png', { width: 100, height: 100 });
    mk('https://x/tiny.png', { width: 16, height: 16 });
    mk('https://x/below.png', { y: 5000 });
    expect(run().visibleImageUrls).toEqual(['https://x/big.png']);
  });

  it('a closed shadow root cannot be seen, so the report says nothing about it unless the page marks it', () => {
    const host = document.createElement('div');
    host.setAttribute('data-ai-editor-closed-shadow', '');
    put(host, {});
    expect(run().reasons).toEqual(['closed-shadow-root']);
  });

  it('reasons are unique and sorted', () => {
    put(document.createElement('canvas'), {});
    put(document.createElement('canvas'), {});
    const v = document.createElement('video');
    v.setAttribute('src', 'a.mp4');
    put(v, {});
    expect(run().reasons).toEqual(['canvas', 'media']);
  });
});
