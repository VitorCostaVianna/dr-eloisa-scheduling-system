export default function PublicLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <header className="border-b px-4 py-4">
        <div className="mx-auto w-full max-w-xl font-semibold">Dra. Eloísa Paiva</div>
      </header>
      <div className="flex flex-1 flex-col">{children}</div>
      <footer className="border-t px-4 py-4 text-sm text-muted-foreground">
        <div className="mx-auto w-full max-w-xl">Consultório odontológico em Belo Horizonte</div>
      </footer>
    </>
  );
}
