import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Aviso de privacidade — Dra. Eloísa Paiva' };

// RASCUNHO (spec 10.7): o texto final não foi redigido nem revisado; sem ele não há go-live.
// O que está entre colchetes ainda precisa ser informado pela clínica. Nada aqui é inventado.

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export default function PrivacidadePage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-7 px-4 py-8 leading-relaxed break-words">
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Aviso de privacidade</h1>
        <p className="rounded-xl border border-destructive/40 px-4 py-3 text-sm">
          Rascunho pendente de revisão. Este texto ainda não é a versão final.
        </p>
      </div>
      <Section title="Controladora">
        <p>
          A clínica odontológica da Dra. Eloísa Paiva, em Belo Horizonte, inscrita no CNPJ [CNPJ a
          preencher].
        </p>
      </Section>
      <Section title="Finalidade">
        <p>Agendamento de consultas e envio de avisos sobre o agendamento.</p>
      </Section>
      <Section title="Base legal">
        <p>[Base legal a definir na revisão deste texto.]</p>
      </Section>
      <Section title="Dados coletados">
        <p>
          Nome, telefone e e-mail e, se você quiser informar, o procedimento e uma observação. Não
          pedimos CPF, data de nascimento nem endereço.
        </p>
        <p>
          O procedimento e a observação podem revelar informação sobre a sua saúde, que é um dado
          pessoal sensível. Não informe dados de saúde detalhados; isso será conversado na consulta.
        </p>
        <p>
          A página de pedido usa o Cloudflare Turnstile, um serviço de terceiros, para barrar envios
          automáticos. Não há scripts de análise de audiência nem de publicidade.
        </p>
      </Section>
      <Section title="Retenção">
        <p>
          Pedidos não realizados (recusados, cancelados ou expirados) são apagados 7 dias depois de
          encerrados, junto com o cadastro que ficar sem nenhum outro agendamento.
        </p>
        <p>[Prazo de guarda das consultas confirmadas ou realizadas a definir.]</p>
      </Section>
      <Section title="Contato">
        <p>Dúvidas e pedidos sobre os seus dados: [contato da clínica a preencher].</p>
      </Section>
    </main>
  );
}
