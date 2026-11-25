import type { I18nBundle } from "@/lib/i18n/public";
import { PublicDocumentLang } from "./document-lang";
import { I18nProvider } from "./provider";

/**
 * Wrap customer-facing content in the resolved locale: sets `lang`/`dir` on a
 * wrapper element and provides the public catalog to client components
 * (`useT`, `useTn`, `useFormat`). Server component.
 *
 * Layouts mount it once for the page chrome; a page that resolves a more
 * specific locale (`?lang=`, the contact's language) nests another one.
 */
export function PublicI18n({
  i18n,
  as: Wrapper = "div",
  className,
  style,
  children,
}: {
  i18n: I18nBundle;
  as?: "div" | "main";
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <Wrapper {...i18n.langProps} data-locale={i18n.locale} className={className} style={style}>
      <I18nProvider locale={i18n.locale} messages={i18n.messages} currency={i18n.currency} timezone={i18n.timezone}>
        <PublicDocumentLang {...i18n.langProps} />
        {children}
      </I18nProvider>
    </Wrapper>
  );
}
