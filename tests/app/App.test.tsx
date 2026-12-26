// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../../src/app/renderer/App';

describe('App', () => {
  it('renders the shell with a Projects heading', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeTruthy();
  });
});
