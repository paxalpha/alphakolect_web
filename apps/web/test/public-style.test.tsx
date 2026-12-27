import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PublicHome from '../src/app/(public)/page';

describe('the front page', () => {
  it('has no inline style for the content security policy to block', () => {
    const markup = renderToStaticMarkup(<PublicHome />);
    expect(markup).toContain('<img');
    expect(markup).not.toContain('style=');
  });
});
