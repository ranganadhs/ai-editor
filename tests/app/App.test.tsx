// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { App } from '../../src/app/renderer/App';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

describe('App', () => {
  it('renders the shell with a Projects heading', () => {
    render(
      <ApiProvider api={fakeApi({ jobs: { current: async () => null }, projects: { list: async () => [] } })}>
        <App />
      </ApiProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeTruthy();
  });
});
