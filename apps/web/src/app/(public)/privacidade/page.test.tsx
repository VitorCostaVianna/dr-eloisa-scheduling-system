import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PrivacidadePage from './page';

// Camada W. Spec 10.7: aviso de privacidade (rascunho; sem o texto final não há go-live).

afterEach(cleanup);

describe('[RN-72] aviso de privacidade (rascunho)', () => {
  it('[W] tem o h1 e está marcado como "pendente de revisão"', () => {
    render(<PrivacidadePage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Aviso de privacidade' })).toBeInTheDocument();
    expect(document.body).toHaveTextContent(/pendente de revisão/i);
  });

  it.each(['Controladora', 'Finalidade', 'Base legal', 'Dados coletados', 'Retenção', 'Contato'])(
    '[W] tem a seção "%s"',
    (name) => {
      render(<PrivacidadePage />);
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    },
  );

  it('[W] cita o CNPJ e a retenção de 7 dias dos pedidos não realizados', () => {
    render(<PrivacidadePage />);
    expect(document.body).toHaveTextContent(/CNPJ/);
    expect(document.body).toHaveTextContent(/7 dias/);
  });
});
