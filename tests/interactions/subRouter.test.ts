import { describe, expect, it, vi } from 'vitest';
import {
  chainMenuHandlers,
  dispatchByAction,
  splitCustomId,
  type ActionRouteTable,
} from '../../src/interactions/menu/subRouter.js';

describe('subRouter: customId parsing, exact action dispatch, and handler chaining', () => {
  it('parses Discord customId into prefix, section, action, and raw parts', () => {
    expect(splitCustomId('menu:nav:admin_ai:channels')).toEqual({
      prefix: 'menu',
      section: 'nav',
      action: 'admin_ai',
      parts: ['menu', 'nav', 'admin_ai', 'channels'],
    });
    expect(splitCustomId('img:open_workbench')).toEqual({
      prefix: 'img',
      section: 'open_workbench',
      action: undefined,
      parts: ['img', 'open_workbench'],
    });
  });

  it('dispatches exact routes and treats void handlers as handled', async () => {
    const visited: string[] = [];
    const table: ActionRouteTable<{ value: string }> = {
      exact: {
        home: (ctx) => {
          visited.push(`exact:${ctx.value}`);
        },
        decline: () => false,
      },
    };

    expect(await dispatchByAction('home', { value: 'ok' }, table)).toBe(true);
    expect(await dispatchByAction('decline', { value: 'no' }, table)).toBe(false);
    expect(await dispatchByAction('unknown', { value: 'x' }, table)).toBe(false);
    expect(await dispatchByAction(undefined, { value: 'x' }, table)).toBe(false);
    expect(await dispatchByAction('toString', { value: 'proto' }, table)).toBe(false);
    expect(visited).toEqual(['exact:ok']);
  });

  it('chains sub-handlers in order and stops at first match', async () => {
    const h1 = vi.fn(async (_id: string) => false);
    const h2 = vi.fn(async (_id: string) => true);
    const h3 = vi.fn(async (_id: string) => true);

    const handled = await chainMenuHandlers([h1, h2, h3], 'menu:solo:daily');
    expect(handled).toBe(true);
    expect(h1).toHaveBeenCalledWith('menu:solo:daily');
    expect(h2).toHaveBeenCalledWith('menu:solo:daily');
    expect(h3).not.toHaveBeenCalled();

    const noneHandled = await chainMenuHandlers([h1], 'menu:other');
    expect(noneHandled).toBe(false);
  });
});
