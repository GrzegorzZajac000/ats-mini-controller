import { screen } from '@testing-library/react';
import { Radio } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Button from './Button';

describe('Button', () => {
  it('is a type="button" by default, named by its text, icon hidden', () => {
    renderWithIntl(<Button icon={Radio}>Connect</Button>);
    const button = screen.getByRole('button', { name: 'Connect' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('disabled: native attribute, out of the tab order, no clicks', async () => {
    const onClick = vi.fn();
    const { user } = renderWithIntl(<Button disabled onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toBeDisabled();
    await user.tab();
    expect(button).not.toHaveFocus();
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('loading: stays focusable, busy and inert to clicks, keeps its name', async () => {
    const onClick = vi.fn();
    const { user } = renderWithIntl(<Button loading onClick={onClick}>Upload</Button>);
    const button = screen.getByRole('button', { name: 'Upload' });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.tab();
    expect(button).toHaveFocus();
    await user.click(button);
    await user.keyboard('{Enter}');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders another element with `as` and gives it no type', () => {
    renderWithIntl(<Button as="a" href="/en/guides" variant="primary">Guides</Button>);
    const link = screen.getByRole('link', { name: 'Guides' });
    expect(link).not.toHaveAttribute('type');
    expect(link).toHaveAttribute('href', '/en/guides');
  });

  it('a disabled link is announced as such and does not navigate', async () => {
    const onClick = vi.fn();
    const { user } = renderWithIntl(<Button as="a" href="#x" disabled onClick={onClick}>Docs</Button>);
    const link = screen.getByRole('link', { name: 'Docs' });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    await user.click(link);
    expect(onClick).not.toHaveBeenCalled();
  });
});
