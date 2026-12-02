import { describe, expect, it } from 'vitest';
import { matchesUserSearch } from './userSearch';

describe('user search', () => {
  const user = { name: 'Lucas Oliveira', email: 'lucasoliveiraleon@gmail.com' };

  it('matches the name and email independently', () => {
    expect(matchesUserSearch(user, 'Lucas')).toBe(true);
    expect(matchesUserSearch(user, 'leon')).toBe(true);
    expect(matchesUserSearch(user, '  GMAIL.COM ')).toBe(true);
    expect(matchesUserSearch(user, 'missing')).toBe(false);
  });

  it('matches accents and case in the name', () => {
    expect(matchesUserSearch({ name: 'José da Silva', email: 'jose@example.invalid' }, 'JOSE')).toBe(true);
  });
});
