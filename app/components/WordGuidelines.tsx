/**
 * Which words count, in short. Shown on /regeln and in the rules modal. The
 * full rules are spielwoerter.de's; this is only a summary, so link there.
 */
export default function WordGuidelines() {
  return (
    <>
      <p>
        Die Wortliste wird von <a href="https://spielwoerter.de" target="_blank" rel="noopener noreferrer">spielwoerter.de</a> bezogen und regelmäßig aktualisiert.
        Dort stehen auch die <a href="https://spielwoerter.de/regeln" target="_blank" rel="noopener noreferrer">vollständigen Wortregeln</a>.
      </p>
      <ul>
        <li>Die Umlaute Ä, Ö und Ü sowie das Eszett (ß) werden nicht akzeptiert – stattdessen finden sie als AE, OE, UE sowie SS Verwendung.</li>
        <li>Verben, Hauptwörter und Adjektive werden in all ihren gebeugten Formen anerkannt.</li>
        <li>Abkürzungen (z. B. „BGH", „FCKW") werden nicht akzeptiert.</li>
        <li>Kurzwörter wie „Deo", „Kripo" oder „Web" werden akzeptiert.</li>
        <li>Namen sind noch nicht vollständig in der Wortliste und werden nach und nach aufgenommen. Zulässig sind Familiennamen, Vornamen und geografische Namen, wenn sie im Wörterbuch verzeichnet sind (z. B. „Einstein", „Albert").</li>
      </ul>
    </>
  );
}
