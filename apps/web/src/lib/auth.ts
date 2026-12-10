import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export interface CurrentUser {
  id: string;
  role: 'DENTIST' | 'STAFF';
}

/** `null` = não deu para conferir a sessão: limite de requisições (429) ou erro da API (5xx). */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const cookieStore = await cookies();
  const response = await fetch(`${API_URL}/auth/me`, {
    headers: { Cookie: cookieStore.toString() },
    cache: 'no-store',
  });

  // 429 e 5xx não dizem nada sobre a sessão: mandar para o login deslogaria quem está
  // logado. A página segue, e as leituras de dados dela continuam exigindo a sessão na API.
  if (response.status === 429 || response.status >= 500) return null;

  if (!response.ok) {
    redirect('/login');
  }

  return response.json();
});
