type SearchableUser = { name: string; email: string };

const normalize = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function matchesUserSearch(user: SearchableUser, query: string): boolean {
  const normalizedQuery = normalize(query.trim());
  return !normalizedQuery ||
    normalize(user.name).includes(normalizedQuery) ||
    normalize(user.email).includes(normalizedQuery);
}
