// @vitest-environment node
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AcceptInvitation } from '../src/auth/accept-invitation';
import { ChoosePassword } from '../src/auth/choose-password';
import { ConfirmEmail } from '../src/auth/confirm-email';
import { ForgotPassword } from '../src/auth/forgot-password';
import { SignUpForm } from '../src/auth/sign-up-form';
import { AgentApp } from '../src/agent/agent-app';

// Next renders every page on the server first, where there is no window: a page that touches one while rendering
// fails there, however well it works in a browser (the agent's sign-in did, until this test existed).

const inApp = (page: React.ReactNode) =>
  renderToString(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>);

describe('pages that open without being signed in render on the server', () => {
  it.each([
    ['the agent’s page', <AgentApp key="a" />, 'Sign in'],
    ['sign-up', <SignUpForm key="s" />, 'Create the business account'],
    ['forgotten password', <ForgotPassword key="f" />, 'Send me a link'],
    ['email confirmation', <ConfirmEmail key="e" />, 'Loading'],
    ['choosing a password', <ChoosePassword key="c" kind="reset" />, 'Loading'],
    ['accepting an invitation', <AcceptInvitation key="i" />, 'Loading'],
  ])('%s', (_name, page, text) => {
    expect(inApp(page)).toContain(text);
  });
});
