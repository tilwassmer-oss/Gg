# BreakPoint – Festigkeits-Check für 3D-Druckteile

Web-App, mit der Maker ohne FEM-Kenntnisse prüfen können, ob ein 3D-Druckteil eine Last aushält
und wo es zuerst versagt. Läuft komplett im Browser – keine Installation, kein Server, keine Uploads.

**Bedienung** in fünf Schritten:

Nach jedem Import bietet BreakPoint einen **Schritt-für-Schritt-Assistenten** für Leute ohne jedes Vorwissen an
(Code: `src/app/Guide.tsx`). Gestaltet nach gängigen Wizard-Regeln (NN/g) und der Frage, was ein völlig
unerfahrener Nutzer braucht:

- **Kurzer Start in der Mitte:** „Hält dein Teil?“, ein Satz, *Ja, führ mich* / *Nein, ich stelle selbst ein*.
  Nach „Ja“ schwebt die Karte in ihre Ecke.
- **Modell bleibt sichtbar:** Die Karte ist rechts angedockt, die 3D-Ansicht zentriert das Teil daneben
  (`Viewer.setInsetRight`); kein abgedunkelter Hintergrund. Auf dem Handy sitzt sie unten.
- **Antworten wählen, dann bestätigen:** Ein Klick auf eine Antwort markiert sie nur; die nächste Seite kommt erst
  mit dem Bestätigungsknopf unten rechts (Doppelklick geht auch). **Ja steht immer links von Nein**, „Weiß ich
  nicht“ darunter; in allen Dialogen der Seite steht Abbrechen/Zurück links, Bestätigen rechts.
- **Fünf nummerierte Schritte** (Material · Befestigung · Belastung · Überprüfen · Ergebnis); erledigte Schritte
  bleiben anklickbar, „Weiter“-Knöpfe sagen, wohin es geht. Was schon gesetzt ist, wird beim Zurückspringen
  angeboten („so lassen / noch eine dazu / neu setzen“).
- **„Weiß ich nicht“** bei jeder Frage, mit sicherer Annahme (PLA, gedruckt wie in der Datei, angeschraubt, ganze
  Fläche).
- **Jeder Klick ins Modell wird bestätigt** („Ist die blau markierte Fläche richtig?“) und lässt sich sofort
  rückgängig machen; Hilfe zum Finden der Fläche (Drehen/Zoomen erklärt, feste Ansichten) steht direkt dabei.
  Während einer Frage tun Klicks ins Modell nichts. Nach jeder Befestigung wird gefragt, ob das Teil noch an
  einer weiteren Stelle befestigt ist.
- **Last mit Alltagsvergleichen** (Handy, 1 l Wasser, Laptop, Getränkekiste, Erwachsener) und dem Hinweis, bei
  ruckartiger Belastung das Doppelte anzugeben; die Richtung erklärt, der Pfeil im Modell zeigt sie.
- **Übersicht vor dem Rechnen:** alle Annahmen in Worten mit „ändern“, fehlende Angaben werden blockiert. Kann
  die Rechnung nicht starten, schlägt sie fehl oder wird abgebrochen, steht das mit Grund oben in der Übersicht.
- **Ergebnis vorgelesen:** Urteil in einem Satz, was Rot bedeutet, konkrete nächste Schritte (festeres Material,
  anders herum drucken wenn die Schichten versagen, Last prüfen, stabilere Form vorschlagen lassen in Advanced,
  bei grün: Material vergleichen / mehr Gewicht), dazu ein Satz, wie weit man der Abschätzung trauen kann.
- **Pausieren und fortsetzen** jederzeit; alles Eingestellte steht normal im linken Panel.

1. **Modell** laden (STL/STEP/OBJ/3MF, mm). Enthält die Datei mehrere Körper, wird jeder als
   *Testobjekt*, *Umgebung* oder *Entfernen* zugeordnet (Knöpfe oder Klick im 3D-Fenster). Mehrere
   Testobjekte werden zu einem Teil vereinigt und gelten an den Berührflächen als fest verbunden (verklebt). Jedes
   Testobjekt kann ein **eigenes Material** bekommen (z. B. PLA-Körper mit Stahlstift; „wie oben“ = Material aus
   Schritt 2). Jede Zelle bekommt das Material des Körpers, der sie am meisten füllt (eigene Strahlen je Körper auf
   demselben Gitter); Steifigkeit und Eigengewicht werden je Zelle skaliert, Spannungen an Materialgrenzen nur aus den
   Elementen des eigenen Materials gemittelt und mit dessen zulässiger Spannung bewertet. Grenzen: ein gemeinsames ν
   (das des Hauptmaterials; Hinweis ab 0,06 Unterschied), kein Kontakt/Gleiten, Materialvergleich und
   Material-Was-wäre-wenn entfallen (ein anderes Hauptmaterial braucht eine neue Rechnung). Prüfung: Kragarm halb PLA,
   halb 10-fach steif → Durchbiegung 0,881 statt 0,8875 (Balkentheorie). Code: `parts` in `src/core/analysis.ts`.
   Umgebungskörper werden halbtransparent angezeigt, nicht
   mitgerechnet, und ihre Berührflächen werden als Halterung bzw. Last vorgeschlagen. Danach ersetzt
   eine Objektliste (mit ✕) die Ablagefläche. Bei OBJ-Dateien gibt es das Häkchen *Oben ist Y*: viele
   Programme speichern OBJ mit Y nach oben, BreakPoint nimmt Z als oben („nach unten“ = −Z).
2. **Material** wählen (gruppiert: Kunststoffe – FDM, Kunststoffe – Resin, Metalle). Bei Kunststoffen
   optional „Dieses Modell wird 3D-gedruckt“ → Lage auf dem Druckbett (wie in der Datei / auf der Seite
   X / Y / Fläche anklicken). Das Druckbett wird im 3D-Fenster gezeigt, die Schichthaftung wird dann
   mitgeprüft. Das Teil bleibt dabei massiv; Wände & Infill sind eine eigene, experimentelle Option
   (nur FDM). Bei Metallen gibt es keinen 3D-Druck-Bereich; die Einstellungen bleiben für den Wechsel
   zurück auf einen Kunststoff erhalten.
3. **Halterung**: 📌 *Fest*, ↔ *Gleitend* oder ⚙ *Bolzen* in einer Bohrung (auch mit Fase/Senkung;
   ein Bolzen auf einer ebenen Fläche wird abgelehnt). Im 3D-Fenster zeigen Symbole die Art: schraffiertes
   Quadrat = fest, Platte mit Rollen = gleitend, gestrichelte Achse = Bolzen.
4. **Last**: auf eine *Fläche* oder einen *Punkt* (Advanced zusätzlich: *Kreis* mit wählbarem Durchmesser).
   Angeklickte Lasten wirken standardmäßig *senkrecht auf die Fläche* (drückend); mit Pinsel/Lasso gemalte
   Bereiche starten mit *nach unten*.
   **Auswahl** für *Fest*, *Gleitend* und Flächenlasten: *Klick* (ganze Fläche bis zur Winkel-Toleranz),
   *Pinsel* (Durchmesser in mm, malt zusammenhängend auf der getroffenen Oberfläche) oder *Lasso*
   (Schlinge im Bild; es zählen nur sichtbare Dreiecke – das Modell wird dafür einmal mit der
   Dreiecksnummer als Farbe gezeichnet, verdeckte Rückseiten bleiben außen vor). Alt oder *Entfernen*
   nimmt Bereiche heraus; jeder Strich ist ein Schritt für Rückgängig/Wiederholen (Strg+Z / Strg+Y,
   bis 50 Schritte), Enter übernimmt, Esc leert. Mit Pinsel/Lasso dreht die rechte Maustaste die Ansicht
   (ein Pinselstrich neben dem Modell dreht ebenfalls); auf dem Tablet zum Drehen wieder *Klick* wählen.
   Code: `src/app/selection.ts`, Viewer `setSelectMode`.
   **3D-Ansicht:** linke Maustaste dreht, rechte Maustaste oder gedrücktes Mausrad verschiebt, Mausrad zoomt
   (mit Pinsel/Lasso: links wählt, rechts dreht). Die Darstellung wird je nach Gerät feiner: Kerne und
   Arbeitsspeicher ergeben drei Stufen (Modellkanten Größe/60 … /120 bis 200 k … 700 k Dreiecke, Ergebnisfläche
   1,5 … 0,8 Voxel bis 300 k … 1 M Dreiecke; Handy/Tablet immer die kleinste). Code: `src/viewer/detail.ts`.
5. **Berechnen** (nach „Bearbeiten“: *Neu berechnen*; oben führt „Ergebnis ansehen“ zurück).

Der **Ergebnis-Screen** spricht Laiensprache: „Hält – mit genug Reserve“ / „Hält – aber knapp“ /
„Zu wenig Reserve“ / „Bricht wahrscheinlich“, dazu „verträgt etwa das x-Fache“ (bezogen auf die oben
angezeigte, gerechnete Last), *Bruchgefahr ab ca.
X kg* und *Empfohlen bis ca. Y kg* (die Hälfte). Die Schwachstelle ist eine ruhige rote
Zielmarke (Kreis mit Strichen, konstante Bildschirmgröße), die das Ergebnis nicht verdeckt. Weiter:

- Ansichten **Spannung** (Voreinstellung in beiden Modi; die Legende nennt die zulässige Spannung) /
  **Auslastung** (Spannung / zulässige Spannung in %, feste Skala 0–100 %, rot erst ab 100 %) /
  **Zug/Druck / Verformung**. Die Verformung wird überhöht gezeigt; die Angabe „× N überhöht · max. X mm“
  und der Schalter 1:1 nur in Advanced. Die Überhöhung bezieht sich auf die gerechnete Last, damit
  die Form über die Laststufen einer nichtlinearen Rechnung linear mitwächst. Halterungen und
  Lastpfeile sind im Ergebnis standardmäßig aus (ein gemeinsamer Schalter blendet sie ein).
  Nicht bewertete Stellen (Ränder fester Einspannungen, Punktlasten) sind **grau**.
- **Schnittebene** X/Y/Z – solange ein Schnitt aktiv ist, wird das Teil unverformt gezeigt
- **Genauigkeit (automatisches Konvergenzband)**: Nach jeder Rechnung werden im Hintergrund zwei weitere
  Würfelgrößen gerechnet (Faktor √2; bis 50k Würfel eine gröbere und eine feinere, darüber zwei gröbere,
  zusammen etwa die halbe Rechenzeit). Aus den drei Auslastungen folgen die beobachtete Konvergenzordnung p und
  eine Richardson-Extrapolation. Angezeigt wird „Rechnung stabil“ (Netze innerhalb 5 % – darunter liegt die
  Streuung durch das Würfelraster), ein Band (Essential nur der vorsichtige Wert: „eher das x-Fache“) oder
  bei weiter wachsender Spitze (p ≤ 0,3) der Hinweis auf eine scharfe Innenecke. Die Bewertung selbst
  bleibt die der Hauptrechnung. Code: `src/core/convergence.ts`.
- Die Ampel und die Material-Chips tragen zusätzlich ein Symbol (✓ / ! / ✕).
- Ändert man nach dem Rechnen nur Lastbeträge, wird das Ergebnis linear umgerechnet statt neu gerechnet.
- **Messwerte** (max. Spannung, zulässige Spannung, …) erst auf Klick
- **Materialvergleich**: zuerst nur das gewählte Material, weitere derselben Kategorie aufklappbar
  (Klick übernimmt), auf Wunsch alle Kategorien
- **Speichern**-Menü mit fünf Optionen: *Projekt mit Ergebnis* (`.breakpoint`, öffnet ohne Neurechnung;
  ältere `.printcheck`-Dateien lassen sich weiter öffnen), *Projekt ohne Ergebnis* (kleine Datei),
  *Bericht* (eigenständige HTML-Seite mit Bild, Bewertung, Modell- und Messwerten, druckbar als PDF),
  *Bild* (PNG der Ansicht) und *Messwerte* (CSV, Semikolon-getrennt). Code: `src/app/report.ts`.

Erklärtexte und der Hinweis zur Genauigkeit liegen hinter den ⓘ-Knöpfen; ein Bodenraster
(Maßstab unten links) und ein XYZ-Achsenkreuz helfen bei der Orientierung.

Oberfläche: helles und **dunkles Design** (Mond/Sonne oben rechts, folgt beim ersten Start der
Systemeinstellung), einheitliche Strich-Piktogramme statt Emojis. Die Auslastungs-Skala ist fest
(0–100 %); die übrigen Skalen laufen von **dunkelblau** (am wenigsten belastet) bis **rot** (Maximum
der bewerteten Stellen = Schwachstelle bzw. gemeldete max. Verformung).

**Wände & Infill (experimentell, nur FDM-Kunststoffe):** Standardmäßig wird jedes Teil massiv gerechnet.
Erst das Häkchen „Wände & Infill berücksichtigen“ (Badge *Experimentell*) bezieht die Füllung ein –
Essential als Voreinstellung (*Massiv*, *Leicht* 2 Wände/10 %, *Standard* 3 Wände/20 %, *Stabil* 4
Wände/40 %), Advanced mit Wanddicke in mm und Infill in %. Die Zellen innerhalb der Wanddicke (exakte
Abstandstransformation zur Oberfläche) zählen voll, das Infill mit Dichte ρ zählt mit 0,5·ρ Steifigkeit und
ρ Masse. Masse und Eigengewicht berücksichtigen die Füllung. **Achtung:** Ein Druckversuch an
30-mm-PLA-Würfeln zeigt, dass das Modell die Festigkeit bei 10–30 % Infill bis etwa 3-fach überschätzt
(das Knicken der Infill-Stege fehlt). Bis zur Kalibrierung nur als grobe Orientierung verwenden; ein so
gerechnetes Ergebnis trägt den Hinweis „Mit experimentellem Infill-Modell gerechnet“. Eine Änderung der
Füllung macht das Ergebnis ungültig (Neu berechnen), die Druckrichtung dagegen nicht.

### Materialien

Typische Werte aus Datenblatt bzw. Norm, keine Garantie. Gewählt wird im Material-Dialog mit
aufklappbaren Kategorien: in Essential Name + kurze Beschreibung, in Advanced die änderbare Tabelle
(Kategorie fest). Namen und Beschreibungen gibt es auf Deutsch und Englisch. `strength` bedeutet bei **Kunststoffen** die Zugfestigkeit des
Vollmaterials, bei **Metallen** die Streckgrenze Rp0,2 (Mindestwert). Zulässig ist
Festigkeit × Abminderung: Kunststoffe 0,5 (Druckqualität, Streuung), Metalle 1 (die Mindest-Streckgrenze
ist schon ein sicherer Kennwert). Den Schichtfaktor gibt es nur bei Kunststoffen.

| Kategorie | Materialien |
|---|---|
| Kunststoffe – FDM | PLA, PETG, ABS, ASA, PC, PA12 (Nylon), PA-CF, PLA-CF, PP |
| Kunststoffe – Resin | Standard-Resin (SLA/DLP), Tough-Resin (Druckrichtung ja, kein Infill) |
| Metalle | Baustahl S235/S355, Edelstahl 1.4301, Aluminium EN AW-6061-T6/6082-T6, Messing CuZn39Pb3, Titan Ti-6Al-4V (kein 3D-Druck) |

Bewusst nicht enthalten: TPU (stark nichtlinear) und Holz (stark anisotrop) – eine linear-isotrope
Rechnung wäre irreführend. Gespeicherte Materiallisten älterer Versionen werden beim Laden ergänzt
(eigene Werte bleiben, neue Materialien werden angehängt).

### Zwei Programme: Festigkeit prüfen / Generatives Design

Beim Öffnen wählst du das Programm (Startbildschirm; direkt per `?app=check` bzw. `?app=gd`). Beide sind
gleich aufgebaut – 1 Modell, 2 Material, 3 Halterungen, 4 Lasten – und behalten das geladene Teil, wenn du
über den Programm-Knopf oben links wechselst.

- **Festigkeit prüfen** (Petrol/Blau): 5 Berechnen → Ergebnis mit Spannungen, Verformung, Sicherheit.
- **Generatives Design** (Essential Rosa, Advanced Lila): 5 Erhalten & Freihalten (Advanced: Bauraum &
  Zonen), 6 Ziel & Berechnen (möglichst steif / möglichst leicht; Advanced zusätzlich Variantenvergleich,
  Auflösung, Stegdicke, Symmetrie, Lastfall-Gewichte). Methode: `docs/generative-design.md`.
- **Brücken:** Im GD-Ergebnis öffnet „Form nachrechnen“ die Form in *Festigkeit prüfen*; dort führt
  „Zurück zum Generativen Design“ wieder zum Ergebnis. Aus *Festigkeit prüfen* (Bearbeiten und Ergebnis)
  führt „Zum Generativen Design“ mit demselben Teil, denselben Halterungen und Lasten hinüber.

### Essential / Advanced

Oben in der Mitte schaltet **Essential ↔ Advanced** um (wird gespeichert). Die Modi haben eigene
Akzentfarben: Essential Petrol (#0D9488), Advanced Violett (#7C3AED). Advanced blendet zusätzliche
Zeilen direkt an Ort und Stelle ein. Beim Zurückschalten
bleiben aktive erweiterte Einstellungen wirksam – ein Hinweis-Chip „N erweiterte Einstellung(en)
aktiv“ zeigt sie an (*anzeigen* / *zurücksetzen*). Daneben: Lasteinheit **kg ↔ N**.

**Eingaben (Advanced)**
- Lastarten: *Kraft* (Richtung als Preset oder freier Vektor), *Fernlast* (Kraft an einem Punkt
  außerhalb, mit Hebelarm – RBE3-artig verteilt), *Lagerlast* (Bolzen drückt cosinusverteilt auf die
  Bohrungshälfte), *Drehmoment* (N·m um die Flächen- bzw. Bohrungsachse)
- Feste Lagerung je Achse X/Y/Z sperrbar (Symmetrie, einachsige Führung)
- Auflösung per Regler von *Am schnellsten* (20 k Würfel) bis *Am genauesten* (600 k), Standard 100 k
- Kreislast mit wählbarem Durchmesser
- Mehrere **Lastfälle** (LF 1, LF 2, …) und die Hüllkurve *Ungünstigster*
- Den früheren *Was-wäre-wenn*-Lastregler gibt es nicht mehr: Für eine andere Last neu rechnen (der lineare
  Teil skaliert intern weiter, z. B. für Grenzlast und Materialvergleich)
- **Druckrichtung** (beliebig, über den Druck-Schalter) + **Schichthaftung**: Normal- und Schubspannung in der
  Schichtfuge werden gegen σ_zul × Schichtfaktor geprüft (PLA 0,6, PETG 0,7, ABS/ASA 0,5; in der
  Materialtabelle änderbar). Ändern ohne Neurechnung.

**Auswertung (Advanced)**
- Ansichten σ₁, σ₃, σx/σy/σz, Dehnung, ux/uy/uz, Schichtbeanspruchung; manuelle Farbskala
- **Prüfpunkte**: Klick aufs Modell → von Mises, σ₁/σ₃, |u|, lokaler SF; CSV-Export
- **Lagerkräfte** je Lagerung (Fx, Fy, Fz, Summe = Last + Eigengewicht)
- **Steifigkeit** (N/mm bzw. N·m/°) aus der Nachgiebigkeit f·u
- **Details**: Würfelzahl, -größe, Freiheitsgrade, Iterationen, Rechenzeit und die **Netzkonvergenz**
  (Tabelle der drei Netze, beobachtete Ordnung p, extrapolierter SF, Bewertung); der SF in den Messwerten
  trägt das Band, z. B. „1,72 (1,55–1,72)“

> ⚠️ Abschätzung: Das Teil wird als massiv gerechnet – Wände & Infill nur mit der experimentellen
> Option; dazu kommt der konservative Abminderungsfaktor in der Materialtabelle. Ohne Druckrichtung
> wird isotrop gerechnet. Materialwerte sind typische Anhaltswerte.

## Entwicklung

```bash
npm install
npm run dev        # Entwicklungsserver
npm test           # Rechenkern-Tests inkl. Handrechnungen (~1 min)
npm run build      # statische Seite nach dist/
npm run preview    # gebaute Seite lokal ansehen
node e2e/smoke.mjs http://localhost:4173/ /tmp      # Browser-End-to-End-Test (Playwright)
node e2e/advanced.mjs http://localhost:4173/ /tmp   # dto. für den Advanced-Modus
node e2e/select.mjs http://localhost:4173/ /tmp     # Pinsel/Lasso, Rückgängig, Übernehmen
node e2e/parts.mjs http://localhost:4173/ /tmp      # Baugruppe mit zwei Materialien, Speichern/Öffnen
```

Deployment: GitHub Actions (`.github/workflows/ci.yml`) testet jeden Push und veröffentlicht den
Default-Branch auf GitHub Pages (Repo-Einstellung *Pages → Source: GitHub Actions*).

## Rechenverfahren

| Schritt | Umsetzung | Datei |
|---|---|---|
| Import | mehrere Körper (STEP/OBJ/3MF-Objekte, getrennte Schalen); Testobjekte werden vor dem Voxelisieren konform verfeinert (Kantenlänge ≤ Größe/60) und vereinigt; Kontaktflächen zur Umgebung per Raster-Hash (Abstand ≤ 1 % der Größe) | `src/core/mesh.ts`, `src/core/contact.ts` |
| Voxelisierung | Umlaufzahl je Gitter-Säule (Vereinigung überlappender Körper; Paritäts-Fallback bei offenen Netzen); Voxelgröße aus Zielanzahl (Schnell ≈ 25 k, Genau ≈ 200 k, Advanced frei), an die dünnste Abmessung angepasst | `src/core/voxelize.ts` |
| Element | 8-Knoten-Hexaeder mit inkompatiblen Moden (Wilson/Taylor), statisch kondensiert – kein Shear-Locking bei Biegung. Alle Voxel gleich ⇒ eine Elementmatrix | `src/core/hex8.ts` |
| Randbedingungen | markierte Dreiecke → freie Voxel-Flächen (Abstand + Normalenrichtung); Last flächengewichtet verteilt; Eigengewicht auf exaktes CAD-Volumen normiert | `src/core/bc.ts` |
| Lagerungen | *Fest*: alle Knoten-Freiheitsgrade gesperrt. *Gleitend* / *Bolzen*: Penalty-Federn k·n nᵀ je Knoten (Flächennormale bzw. radial an der ganzen Wand, axial nur auf einem Knotenring in Wandmitte; Achse per Zylinder-Fit, auch bei Fasen/Senkungen), matrixfrei und im Multigrid mitvergröbert. Vorab Starrkörper-Check (Rang der 6×6-Gram-Matrix je Bauteil) → klare Meldung bei unzureichender Lagerung | `src/core/supports.ts` |
| Was wäre wenn | linear ⇒ je Knoten werden Spannungstensor und Verschiebung für Eigengewicht und jeden Lastfall gespeichert: σ = ρσ_G + λσ_c. Last λ, Dichte ρ, E-Modul und Druckrichtung lassen sich so exakt umrechnen (gleiches ν vorausgesetzt) | `src/core/whatif.ts` |
| Nachgiebige Lager | Jedes Lager hat ein **Gegenstück** (starr, Stahl, Alu, Holz, Kunststoff, Gummi; neue Lager: Stahl; wählbar nur in Advanced, Essential rechnet immer mit Stahl). Statt idealer Sperrung elastische Bettung (Winkler-Federn je Knoten, Fläche × c) mit der Steifigkeit eines Stempels auf elastischem Halbraum: c = E/((1−ν²)·0,88·√A), gedeckelt durch die Penalty-Steifigkeit. Fest: Federn in den gesperrten Achsen, Gleitend/Bolzen: in ihren Richtungen. Der Rand einer Einspannung bleibt eine verklebte Ecke (Spitze wächst mit der Netzfeinheit) und bleibt von der Bewertung ausgenommen | `src/core/supports.ts`, `src/core/analysis.ts` |
| Lasteinleitung über Gegenstück | Kraft auf Fläche/Kreis optional (nur Advanced; Essential: direkt) über ein Gegenstück (starr oder Material): starrer Körper mit Gelenk im Flächenschwerpunkt, über Kontaktfedern (normal c, tangential 0,05·c) an die Fläche gekoppelt. Mit A = K + S und Starrkörperabbildung B: Z = A⁻¹SB (6 rechte Seiten, ein Block-CG), (BᵀSB − BᵀSZ) q = [F; 0], Kontaktkräfte f = S(Bq − u). Drückt das Gegenstück, heben gezogene Knoten ab (Active-Set, ≤ 6 Durchgänge); zieht es, bleibt es verbunden. Ergebnis ersetzt die gleichmäßige Verteilung (Lastfälle, Was-wäre-wenn, nichtlinear, Knicken unverändert). **Punktlasten** nie mehr auf einzelne Knoten: Kontaktfläche Radius ≥ 1,5 Voxel mit Hertz-Druck √(1 − (d/a)²) | `src/core/stamp.ts`, `src/core/loads.ts` |
| Lasten | Kraft flächengewichtet; Punkt-/Kreislast auf die Oberflächenknoten im Radius um den Klickpunkt (Punkt: Hertz-Fläche, s. o.; Kreise < 2 Schnell-Voxel werden wie Einspannungen von der Bewertung ausgenommen); Fernlast/Drehmoment RBE3-artig (f_i = w_i·θ×r_i, θ = I⁻¹M); Lagerlast cosinusgewichtet max(0, −n·d) | `src/core/loads.ts` |
| Lagerkräfte | gesperrte Freiheitsgrade: f − K·u; Penalty-Lager: S·u – Summe = Gesamtlast | `src/core/analysis.ts` |
| Schichthaftung | Normal-/Schubspannung auf der Schichtebene: √(max(σn,0)² + 3τ²) ≤ σ_zul·Schichtfaktor (Schubfestigkeit der Fuge = Zugfestigkeit/√3) | `src/core/tensor.ts` |
| Löser | matrixfreies CG, vorkonditioniert mit geometrischem Multigrid (V-Zyklus, Chebyshev-Glätter, dichte Cholesky auf grobem Gitter); Element-Kernel zur Laufzeit generiert. Alle Lastfälle und das Eigengewicht werden zusammen als **Block-CG** (O'Leary) gelöst: gemeinsamer Suchraum, je rechter Seite 20–35 % weniger Iterationen (Winkel 100k Würfel: 1 Lastfall + Eigengewicht 10,3 → 8,1 s, 3 Lastfälle + Eigengewicht 18,3 → 13,1 s, gleiche Ergebnisse). Bei fast abhängigen Lasten (z. B. zweimal dieselbe Fläche) bricht der Block ab und die Spalten werden einzeln fertig gerechnet | `src/core/fem.ts` |
| Mehrkern | Die Element-Schleife von K·x läuft auf bis zu 8 Threads (SharedArrayBuffer + Atomics): die z-Schichten werden in 2·P Blöcke geteilt, gerade und ungerade Blöcke in zwei Phasen – so schreiben zwei Threads nie denselben Knoten. Braucht eine cross-origin-isolierte Seite: Vite sendet COOP/COEP selbst, auf GitHub Pages ergänzt `public/coi-sw.js` sie (einmaliges Neuladen beim ersten Besuch). Sonst ein Thread, gleiches Ergebnis. 200k Würfel, 4 Kerne: 9,4 s statt 17,4 s. Ebenso verteilt: die Elementschleifen der nichtlinearen Rechnung (Kräfte, Tangente, α-Kondensation) und K_σ beim Knicken – als reine Funktionen in `nlkernels.ts`, Daten in SharedArrayBuffers, plastische Slots atomar vergeben. Winkel 95k Würfel, plastisch + groß + Knicken, 4 Kerne: 287 s → 147 s. `?threads=1` erzwingt einen Thread | `src/core/parallel.ts`, `src/core/nlkernels.ts`, `src/worker/pool.ts` |
| Spannungen | Gauß-Punkt-Spannungen auf Knoten extrapoliert und gemittelt, ein Durchgang tangentialer Glättung an der Oberfläche (dämpft Treppenstufen-Artefakte; nie über die Wanddicke hinweg, damit 1-Voxel-Wände ihre Biegespannung behalten) | `src/core/analysis.ts` |
| Feinrechnung an der Schwachstelle | Nach der Hauptrechnung wird ein Würfel von ±5 Voxeln um die am stärksten ausgelastete Stelle (Hüllkurve aller Lastfälle) mit einem Drittel der Voxelgröße neu voxelisiert und als **Submodell** gerechnet: auf den Schnittflächen die trilinear interpolierten Verschiebungen der Hauptrechnung (u = u_D, rechte Seite f − K·u_D), innen Eigengewicht und alle Lastfälle zusammen im Block-CG. Bewertet wird nur das Innere (ein grober Voxel Abstand zu den Schnittflächen); dort ersetzen die feinen Knoten die groben, auch für Was-wäre-wenn, Materialtausch und Skalieren. Die Anzeigepunkte im Bereich nehmen den höchstbelasteten feinen Oberflächenknoten ihres Umfelds (sonst würde eine schmale Kerbspitze weggemittelt). Liegt eine Halterung oder Last im Bereich, entfällt die Feinrechnung (Details zeigen den Grund). Lochplatte 100×40×5, Bohrung r = 5 unter Zug: grob 23,8 MPa, verfeinert 31,4 MPa, überall gleich fein gerechnet 30,2 MPa; Mehraufwand ≈ 0,4–1 s. Advanced: abschaltbar | `src/core/submodel.ts` |
| Knicken | lineare Eigenwert-Knickanalyse je Lastfall (standardmäßig an, Advanced abschaltbar): kleinster Lastfaktor λ_cr mit (K + λ K_σ) φ = 0, K_σ = Anfangsspannungsmatrix aus den Elementmittelspannungen des Lastfalls. Gelöst als größter Eigenwert von −K_σ φ = μ K φ mit LOBPCG (ein Vektor, K-orthonormal), vorkonditioniert mit einem Multigrid-V-Zyklus – keine inneren Lösungen, ≈ +30 % Rechenzeit. Zulässig = λ_cr × Abminderung, geht als weiteres Kriterium in Sicherheitsfaktor, Grenzlast und Empfehlung ein; λ_cr skaliert mit E (Materialwechsel) und mit der Last. Knickform als Ansicht. Eigengewicht nicht in K_σ | `src/core/buckling.ts` |
| Nichtlinear (Advanced/Essential optional) | Für einen Lastfall: **Plastizität** (Fließfläche druckabhängig nach Raghava, σ_Druck = r·σ_Zug mit r = 1,3 für Kunststoffe (PLA 1,45) und 1 für Metalle (= von Mises); assoziiertes Fließen (plastische Querzahl (2 − r)/(1 + r) = 0,30), Rückprojektion geschlossen in Deviator und Druck, symmetrische konsistente Tangente; r = 1: J2 mit radialer Rückprojektion; stückweise lineare Fließkurve Streckgrenze → Rm bei ε_u, danach ideal plastisch bis Bruchdehnung; Metalle: Re/Rm/A aus der Tabelle, Kunststoffe: Fließbeginn 0,8·Rm) und/oder **große Verformungen** (Total-Lagrange, Green-Lagrange-Dehnung, 2. Piola-Kirchhoff-Spannung; inkompatible Moden als eigene Unbekannte). Newton-Verfahren mit matrixfreier konsistenter Tangente, CG mit Block-Vorkonditionierung (elastischer Multigrid-V-Zyklus), Energie-Liniensuche; Laststeigerung mit Schrittweitensteuerung, Eigengewicht konstant. Versagen: duktiler Bruch über Schädigung D = Σ Δε_p / (A · f(η)) mit Spannungsmehrachsigkeit η (Rice–Tracey für η ≥ 0, f = 1 im einachsigen Zug; für −1/3 < η < 0 steigend ∝ (1 + 3η)^−0,46 nach Bao–Wierzbicki, kein Bruch für η ≤ −1/3, also nicht unter Druck), Festigkeit (elastisch) oder Schichthaftung erreicht; kein Gleichgewicht mehr ⇒ Kollaps (Fließgelenk-Mechanismus, Durchschlagen/Knicken). Grenzlast auf 2 % (Modus „Genau“) bzw. 5 % („Schnell“) eingegabelt, das Intervall wird angezeigt; zulässig = Versagenslast × Abminderung; gilt die Rechnung für das gewählte Material, ist sie Grundlage der Bewertung (Knicken bleibt Grenze). Last-Verformungs-Kurve und bis zu 8 Lastschritte (Spannung, Verformung, plastische Dehnung) | `src/core/nonlinear.ts` |
| Bewertung | von Mises; nur eine Zone von 2 „Schnell“-Voxeln um den *Rand* fester Lagerungen (≥ 2 gesperrte Achsen) und um Punktlasten wird ausgeklammert (Singularitäten); das Innere großer Einspannflächen wird bewertet. Max. Verformung ebenfalls ohne diese Stellen, Steifigkeit bei Punktlast nicht angegeben. Bohrungen, Bolzen, Gleitlager und Lastflächen werden ausgewertet. σ_zul = Festigkeit × Abminderung; Grenzlast löst σ_eq(σ_G + λσ_L) = σ_zul (σ_eq nach Raghava, für r = 1 von Mises; bleibt quadratisch in λ), „empfohlen“ dasselbe mit σ_zul / SF_grün | `src/core/whatif.ts` |
| Generatives Design (eigenes Programm; Stand Stufe 1, v2 siehe `docs/generative-design.md`) | Topologieoptimierung im Bauteilvolumen nach SIMP: Steifigkeit E·(10⁻³ + (1−10⁻³)ρ³) je Voxel, minimiert wird die Summe der Nachgiebigkeiten fᵀu aller Lastfälle (ohne Eigengewicht) bei vorgegebenem Materialanteil (Schieber 10–90 %). Dichtefilter (lineares Hütchen, Radius 2 Voxel) gegen Schachbrettmuster, Heaviside-Projektion des gefilterten Felds (η = 0,5, Schärfe β = 1 → 16, verdoppelt, sobald die Steifigkeit steht) für eine klare Schwarz-Weiß-Form – ohne sie bleiben große graue Bereiche, und der Schnitt bei 0,5 zerlegt die Struktur. Optimality-Criteria-Update (Bisektion auf λ, Schrittweite 0,2) über Projektion und Filter, Voxel an Lagern und Lasten bleiben voll. Je Iteration ein CG-Lösen mit Warmstart (Toleranz 10⁻⁴) auf demselben Mehrgitter, dessen Elementgewichte nur umgewichtet werden (`reweightHierarchy`). Ende bei β = 16 und Änderung < 0,01 bzw. stehender Steifigkeit, sonst nach 80 Iterationen; Raster höchstens 100 k Voxel. Ergebnis: geglättete Oberfläche (ρ = 0,5, Taubin; Zellen, die sich nur an einer Kante berühren, werden überbrückt, damit jede Kante genau zwei Dreiecke hat) als STL. **Nachrechnen** (Stufe 2): die Oberfläche wird zum Modell, Halterungen und Lasten werden geometrisch übertragen (Dreiecke, deren Schwerpunkt ≤ 1 Voxel von der markierten Fläche liegt und die gleich ausgerichtet sind; `src/core/transfer.ts`), gerechnet mit halber Voxelgröße der Optimierung, damit dünne Stege erhalten bleiben; „Zurück zum Original“ stellt alles wieder her. Grenzen: optimiert nur die Steifigkeit, keine Überhang-/Mindestwandregeln | `src/core/topopt.ts` |

Teile, die mit keiner Halterung verbunden sind, werden ignoriert (Warnung).
Einheiten intern: mm, N, MPa, t/mm³.

## Qualitätssicherung

`npm test` prüft u. a. (Modus „Genau“ < 5 %, „Schnell“ < 15 % Abweichung, gegen die *nominale*
CAD-Geometrie):

| Testfall | Größe | typ. Abweichung Genau |
|---|---|---|
| Kragbalken 100×10×10, Einzellast | Durchbiegung (Timoshenko) | 1,0 % |
| | Biegespannung bei L/4, L/2, 3L/4 | 0,2 % |
| | gemeldetes Maximum vs. Balkentheorie am Ort | 0,7 % |
| Zugstab | σ = F/A, Verlängerung FL/EA | 0,0 % / 0,4 % |
| Kragbalken unter Eigengewicht | Durchbiegung, Biegespannung, Masse | 0,6 % / 0,4 % / 0 % |
| Rundstab (Treppenstufen-Oberfläche) | σ = F/A, Verlängerung, Maximum | < 5 % |
| um 30° gedrehter Kragbalken | Durchbiegung, Maximum | < 5 % |
| Netzkonvergenz | 3 Voxelgrößen, Änderung der feinsten zwei | < 2 % |
| Balken auf zwei Bolzen (Querbohrungen), Mittellast | Durchbiegung, Biegespannung | 0,5 % / 0,4 % |
| Zugstab auf drei gleitenden Flächen | σ = F/A, Verlängerung (exakt einachsig) | < 1 % |
| Was wäre wenn | Laständerung bzw. Materialwechsel PLA→ABS vs. echte Neurechnung | < 10⁻⁶ |
| Lagerkräfte | Summe = Last + Eigengewicht; zwei Bolzen tragen je die Hälfte | < 0,5 % |
| Generatives Design, Kragbalken 60×4×20 (40 %) | Materialanteil, Fachwerk-Kragarm, Oberfläche geschlossen, STL-Größe | 0,0 % / Steifigkeit 35 % des Vollteils |
| Generatives Design nachgerechnet, Kragbalken 40×4×12 (40 %) | Verformung der übernommenen Form vs. Vorhersage der Optimierung; übertragene Einspannfläche | 2,01 × vs. 2,11 × des Vollteils / 70–110 % der Fläche |
| Steifigkeit | F/δ vs. Balkentheorie | 1,0 % |
| Torsion Vierkantstab | τ_max, Verdrehwinkel vs. Saint-Venant | 0,6 % / 0,3 % |
| Fernlast / Lagerlast | Momentenverhältnis, nur untere Bohrungshälfte belastet, Gesamtkraft exakt | < 1 % |
| achsweise Sperrung | exakter einachsiger Zug; nur eine Achse ⇒ „nicht ausreichend gelagert“ | < 1 % |
| Lastfälle | jeder Lastfall = Einzelrechnung, Hüllkurve = ungünstigster | < 10⁻⁶ |
| Schichthaftung | maßgebend quer zu den Schichten, wirkungslos längs; Torsion mit Schichten quer zur Achse: Schub maßgebend | – |
| Platte mit Bohrung d/W = 0,25 (Zug) | Kerbspannung vs. Heywood, Ort der Schwachstelle | 5,8 % (600 k: 0,5 %) |
| Kragbalken t = 6,3 / 5,7 / 2,4 mm mit 1-mm-Würfeln | Durchbiegung, Randspannung (Wand kein Vielfaches der Würfel) | ≤ 1,2 % / ≤ 1,5 % |
| Hohlbalken 10×10, 1 mm Wand, 0 % Infill | Durchbiegung vs. I_hohl, Masse | 1,7 % / 0 % |
| 1-Voxel-Platte unter Biegung | Randspannung vs. Balkentheorie | < 0,1 % |
| Lasche mit Lagerlast | Schwachstelle am Nettoquerschnitt der Bohrung | – |
| Lasche am Bolzen gehalten | Maximum zwischen Bolzenlösung unendliche Platte (Kelvin + Michell) und Lagerlast; Lagerkräfte | im Intervall / < 0,5 % |
| breite Platte, Bohrung am Bolzen | Spitze an der gezogenen Wand, > Lösung unendliche Platte, < Lagerlast | 1,18 / 1,22 × Lösung |
| Platte mit Bohrung, Schnell | Kerbspannung vs. Heywood | 12,9 % (Grenze 15 %) |
| Kragbalken: Maximum vs. F·(L−x_e)·c/I | Einspannung um Ausschlusszone x_e verschoben, Ort ≤ H/2 | 4,0 % / gedreht 2,2 % |
| Bolzen, Last quer | Spitze an der Bohrung Schnell → Genau | 6,5 % (< 10 %) |
| Punktlast | max. Verformung Schnell ↔ Genau, Balkentheorie | < 3 % / < 5 % |
| Bohrung mit Fase/Senkung | ganze Wand aus einem Klick, Achse | exakt |
| Oberflächenwerte | Plattenrand t = 1,4 / 0,7 vs. Balkentheorie bzw. Knotenfeld | 3,4 % / 3,3 % |
| Bohrungsauswahl | 6-, 8- und 48-eckige Bohrung komplett aus einem Klick; Bolzen auf Einzelfacette ohne NaN | – |
| Grenzlast / empfohlen | mit Eigengewicht und Schichtkriterium: SF genau 1 bzw. SF_grün | < 10⁻⁶ |
| Mehrere Körper | Vereinigung überlappender Körper, Schalen-Erkennung, Verfeinerung (dicht, Volumen exakt), Kontaktfläche | exakt |
| Punkt-/Kreislast | Gesamtkraft, Radius, Lagerkraft | < 10⁻⁶ |
| Zugstab auf nachgiebiger Einspannung | Zusatzverlängerung vs. F/(c·A) | < 5 % |
| Kragbalken, Einspannung an Stahl / Kunststoff | Verformung größer als starr, Spannung (ohne Rand) wie starr | < 5 % |
| Starres Gegenstück auf Stirnfläche (Zug und Druck) | Fläche verschiebt sich gleichmäßig, Lagerkraft = Last | < 0,5 % |
| Gummi-Gegenstück | ≈ gleichmäßiger Druck | < 2 % |
| Projektdatei | Achs-Sperren, Gegenstück der Lager und Lasten bleiben erhalten | exakt |
| Euler-Knickstab (eingespannt–frei) 100×4, 200×6, 60×10 | Knicklast vs. π²EI/(4L²) | 0,1 % / 0,1 % / 1,4 % (Schub) |
| Zugstab | kein Knicken (λ_cr = ∞) | – |
| Zugstab S235 plastisch | Versagenslast vs. Rm·A | 0,3 % |
| Kragbalken ideal plastisch | Fließgelenk-Last vs. M_p/L (kurzer Balken, Einspannung behindert) | +15 % (Grenze +20 %) |
| Elastica (PL²/EI = 1, große Verformung) | Spitzenabsenkung vs. 0,302·L (linear: L/3) | < 6 % (fein: 0,1 %) |
| Nichtlinear: Skalieren, Materialwechsel | Versagenslast in kg bleibt, anderes Material ⇒ linear | exakt |
| Raghava-Fließfläche | einachsig Zug σ und Druck r·σ auf der Grenze; Druckstab PLA trägt linear r-mal mehr als Zugstab | exakt / < 3 % |
| Duktiler Bruch | Druckklotz S235 plastisch: kein Bruch (η = −1/3); PLA-Stab plastisch: Zug versagt bei Rm·A, Druck bei r·Rm·A ohne Bruch | – / < 4 % |
| Reine Biegung 80×10×4 PLA (Bambu-Datenblatt σ_t 35 MPa, A 12,2 %), Endmomente über Stahlblöcke | scheinbare Biegebruchspannung vs. vollplastisch: r = 1 → 1,5·σ_t = 52,5 MPa; r = 1,3 → 3σ_tσ_c/(σ_t+σ_c) = 59,3 MPa | 52,1 / 59,3 MPa (−1 % / 0 %) |

Dazu Element-Tests (Symmetrie, Starrkörpermoden, Patch-Test), Voxelisierung, Import,
Fehlerfälle (u. a. nur ein Bolzen / nur eine Auflage ⇒ „nicht ausreichend gelagert“),
Projektdatei-Round-Trip und Vollständigkeit der Übersetzungen (DE/EN).

## Bekannte Grenzen
- **Scharfe Innenecken** (ohne Radius) sind mathematische Spannungssingularitäten: die Spitzenspannung
  steigt mit feinerem Netz weiter an – auch durch die Feinrechnung an der Schwachstelle (Beispiel-Winkel,
  Schnell: 11,0 MPa ohne, 15,3 MPa mit Feinrechnung). Reale Radien modellieren – mit Verrundung konvergiert
  das Ergebnis. Entlang einer langen Kante zeigt nur der fein gerechnete Abschnitt die höhere Spitze.
- Voxel-Treppenstufen: schräge/runde Flächen werden stufig abgebildet; Wände mit < 2 Voxeln Dicke
  werden gewarnt.
- Wände, die dünner als ein Würfel sind und nicht auf dem Raster liegen (z. B. 0,7 Würfel): die
  Randspannung liegt bis ca. 30 % zu niedrig (Randgewichtung des einzelnen Würfels). Feinere Auflösung
  wählen; Wände ab ~1 Würfel sind innerhalb weniger Prozent.
- Teilweise gefüllte Randwürfel: Der Voxelizer misst je Würfel den Füllgrad (4×4 Strahlen) und je Achse,
  wie weit die echte Oberfläche über die Würfelkante hinaus- bzw. hereinragt. Dünne Wände (≤ 8 Würfel)
  bekommen Randgewichte, deren Biegesteifigkeit der echten Wanddicke entspricht; sonst zählt jeder
  Würfel mit seinem Füllgrad. Randspannungen werden auf die echte Oberfläche extrapoliert. Damit
  springen Verformungen nicht mehr mit der Auflösung (vorher bis 15 %, bei 2,4-mm-Wand +70 %).
- Lager sind standardmäßig nachgiebig (Gegenstück Stahl, wählbar bis „starr“). Die Bettung ist verklebt
  (beidseitig, kein Abheben am Lager); an der Kante einer Einspannung bleibt eine Spannungsspitze, diese Zone
  wird bei der Bewertung ausgeklammert. Gegenstücke bei Lasten können abheben (einseitiger Kontakt), Reibung
  ist pauschal (tangential 5 % der Normalsteifigkeit).
- *Bolzen* hält die ganze Bohrungswand radial fest (auch die Rückseite, kein Abheben) – wird Last über die
  Bohrung eingeleitet, ist das zu günstig; dafür die *Lagerlast* verwenden. Die Spitze liegt dann an der
  Seite, an der der Bolzen „zieht“. Axial hält nur ein Ring in Wandmitte: Lasten längs der Bolzenachse
  sind physikalisch nicht sinnvoll (ein glatter Bolzen trägt sie nicht) und werden nur grob abgebildet.
  Die starre radiale Haltung erzeugt an der Kante Bohrungswand/Oberfläche eine Singularität: feiner als
  „Genau“ wächst die Spitze dort weiter (0,5 mm: 1,22×, 0,4 mm: 1,79× der analytischen Lösung).
- Kerbspannungen an kleinen Bohrungen brauchen genug Würfel über den Radius: im Modus „Schnell“
  (Bohrung Ø10 ≈ 10 Würfel) liegt die Spitze ohne Feinrechnung bis 15 % zu niedrig, „Genau“ ≈ 6 %, feinste Stufe
  < 1 %. Die Feinrechnung an der Schwachstelle gleicht das für die maßgebende Kerbe weitgehend aus; weitere
  Kerben außerhalb ihres Bereichs bleiben grob. Im Zweifel auf das Konvergenzband achten.
- *Gleitend* ist beidseitig (kein Abheben) und reibungsfrei. Eine breite Auflagefläche verhindert
  dadurch auch das Kippen und wirkt teilweise wie eine Einspannung – für eine echte „gelenkige“
  Lagerung den Bolzen verwenden.
- Materialvergleich und Was-wäre-wenn vernachlässigen Unterschiede in der Querkontraktionszahl ν.
- Schichthaftung: einfaches Festigkeitskriterium mit Pauschalfaktor; die Steifigkeit bleibt isotrop.
- Infill (experimentell) ist „verschmiert“ (homogenes Ersatzmaterial, Faktor 0,5·ρ für typische
  Gitter/Gyroid-Muster); Spannungen und Knicken einzelner Infill-Stege werden nicht aufgelöst – bei wenig
  Infill wird die Festigkeit deutlich überschätzt. Deckschichten oben/unten zählen wie Wände.
- Lineare Rechnung (Standard): linear-elastisch bis zur Festigkeit, kleine Verformungen; biegt sich das Teil
  um mehr als 3 % seiner Größe, erscheint eine Warnung. Die nichtlineare Rechnung (Plastizität / große
  Verformungen) gilt für einen Lastfall und das gerechnete Material; Materialwechsel und Hüllkurve fallen
  auf die lineare Bewertung zurück. Kunststoffe sind dort vereinfacht elastisch-plastisch (keine
  Viskoelastizität/Kriechen, keine Zug-Druck-Asymmetrie). Kerbwirkung bei Dauerlast und Schweißnähte
  werden nicht betrachtet.
- Knicken: ideal gerades Teil (Verzweigungslast); Vorverformungen senken die reale Knicklast, deshalb die
  Abminderung. Die nichtlineare Rechnung mit großen Verformungen erfasst Stabilitätsversagen direkt (Kollaps).
- Nichtlineare Rechnung dauert ein Vielfaches der linearen (je Lastschritt mehrere Newton-Iterationen).
- Laufzeit (Desktop): Schnell ≈ 5 s, Genau ≈ 30–60 s.

## Noch nicht enthalten
Anisotrope Steifigkeit, Kontakt/Abheben, mitgerechnete Umgebungskörper, Ermüdung, TPU,
STEP-/Bericht-Export der Ergebnisse.

## Lizenzen
three.js (MIT), Preact (MIT), occt-import-js (LGPL-2.1, OpenCascade) – siehe `node_modules/*/LICENSE`.
