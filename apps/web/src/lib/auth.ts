import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export interface CurrentUser {
  id: string;
  role: 'DENTIST' | 'STAFF';
}

/** `null` = a API recusou por excesso de requisições (429) e não deu para conferir a sessão. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const cookieStore = await cookies();
  const response = await fetch(`${API_URL}/auth/me`, {
    headers: { Cookie: cookieStore.toString() },
    cache: 'no-store',
  });

  // 429 não diz nada sobre a sessão: mandar para o login deslogaria quem está logado. A
  // página segue, e as leituras de dados dela continuam exigindo a sessão na API.
  if (response.status === 429) return null;

  if (!response.ok) {
    redirect('/login');
  }

  return response.json();
});
