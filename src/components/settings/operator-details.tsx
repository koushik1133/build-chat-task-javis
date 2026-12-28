/** Server setup instructions, folded away: a business owner reads the sentence above, whoever runs the system opens this. */
export function OperatorDetails({ children }: { children: React.ReactNode }) {
  return (
    <details className="mt-1.5 text-xs">
      <summary className="w-fit cursor-pointer rounded py-1 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Setup details for whoever runs this system
      </summary>
      <div className="mt-1 break-words leading-relaxed">{children}</div>
    </details>
  );
}
