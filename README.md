# PrintCheck – Festigkeits-Check für 3D-Druckteile

Web-App, mit der Maker ohne FEM-Kenntnisse prüfen können, ob ein 3D-Druckteil eine Last aushält
und wo es zuerst versagt. Läuft komplett im Browser – keine Installation, kein Server, keine Uploads.

**Bedienung:** Modell laden (STL/STEP/OBJ/3MF, mm) → Material wählen → Lagerung(en) setzen
(📌 *Fest*, ↔ *Gleitend* oder ⚙ *Bolzen* in einer Bohrung) → Fläche(n) mit *Last in kg* belegen →
*Berechnen*. Danach öffnet sich der **Ergebnis-Screen**:

- Ampel, Sicherheitsfaktor, „Hält bis ca. X kg“, markierte Schwachstelle
- **Was wäre wenn:** Last-Regler – Ampel, Werte und Farben ändern sich live, ohne neu zu rechnen
- **Materialvergleich** PLA/PETG/ABS/ASA (Klick übernimmt das Material, ebenfalls ohne Neurechnung)
- Ansichten **Spannung / Verformung / Sicherheit**, überhöhte Verformung, **Schnittebene** X/Y/Z
- **Projekt speichern** als `.printcheck` (Modell, Lagerungen, Lasten, Material, Ergebnis) – beim
  Öffnen erscheint das Ergebnis sofort; außerdem „Bild speichern“

Erklärtexte und der Hinweis zur Genauigkeit liegen hinter den ⓘ-Knöpfen; ein Bodenraster
(Maßstab unten links) und ein XYZ-Achsenkreuz helfen bei der Orientierung.

### Essential / Advanced

Oben rechts schaltet **Essential ↔ Advanced** um (wird gespeichert). Essential bleibt genau so einfach
wie bisher; Advanced blendet zusätzliche Zeilen direkt an Ort und Stelle ein. Beim Zurückschalten
bleiben aktive erweiterte Einstellungen wirksam – ein Hinweis-Chip „N erweiterte Einstellung(en)
aktiv“ zeigt sie an (*anzeigen* / *zurücksetzen*). Daneben: Lasteinheit **kg ↔ N**.

**Eingaben (Advanced)**
- Lastarten: *Kraft* (Richtung als Preset oder freier Vektor), *Fernlast* (Kraft an einem Punkt
  außerhalb, mit Hebelarm – RBE3-artig verteilt), *Lagerlast* (Bolzen drückt cosinusverteilt auf die
  Bohrungshälfte), *Drehmoment* (N·m um die Flächen- bzw. Bohrungsachse)
- Feste Lagerung je Achse X/Y/Z sperrbar (Symmetrie, einachsige Führung)
- Freie Auflösung (5 k – 600 k Würfel)
- Mehrere **Lastfälle** (LF 1, LF 2, …) und die Hüllkurve *Ungünstigster*
- **Druckrichtung** (isotrop / Z / X / Y) + **Schichthaftung**: Normal- und Schubspannung in der
  Schichtfuge werden gegen σ_zul × Schichtfaktor geprüft (PLA 0,6, PETG 0,7, ABS/ASA 0,5; in der
  Materialtabelle änderbar). Umschalten ohne Neurechnung.

**Auswertung (Advanced)**
- Ansichten σ₁, σ₃, σx/σy/σz, Dehnung, ux/uy/uz, Schichtbeanspruchung; manuelle Farbskala und
  „nur SF unter x“
- **Prüfpunkte**: Klick aufs Modell → von Mises, σ₁/σ₃, |u|, lokaler SF; CSV-Export
- **Lagerkräfte** je Lagerung (Fx, Fy, Fz, Summe = Last + Eigengewicht)
- **Steifigkeit** (N/mm bzw. N·m/°) aus der Nachgiebigkeit f·u
- **Details**: Würfelzahl, -größe, Freiheitsgrade, Iterationen, Rechenzeit und **Konvergenz prüfen**
  (Rechnung mit ≈ 2,5× Würfeln, Tabelle mit Abweichungen und Bewertung)

> ⚠️ Abschätzung: Das Teil wird als massiv angenommen; Infill und Wände werden nicht berücksichtigt –
> dafür gibt es den konservativen Abminderungsfaktor in der Materialtabelle. Ohne Druckrichtung
> (Essential) wird isotrop gerechnet.

## Entwicklung

```bash
npm install
npm run dev        # Entwicklungsserver
npm test           # Rechenkern-Tests inkl. Handrechnungen (~1 min)
npm run build      # statische Seite nach dist/
npm run preview    # gebaute Seite lokal ansehen
node e2e/smoke.mjs http://localhost:4173/ /tmp      # Browser-End-to-End-Test (Playwright)
node e2e/advanced.mjs http://localhost:4173/ /tmp   # dto. für den Advanced-Modus
```

Deployment: GitHub Actions (`.github/workflows/ci.yml`) testet jeden Push und veröffentlicht den
Default-Branch auf GitHub Pages (Repo-Einstellung *Pages → Source: GitHub Actions*).

## Rechenverfahren

| Schritt | Umsetzung | Datei |
|---|---|---|
| Voxelisierung | Strahl-Paritätstest je Gitter-Säule; Voxelgröße aus Zielanzahl (Schnell ≈ 25 k, Genau ≈ 200 k), an die dünnste Abmessung angepasst | `src/core/voxelize.ts` |
| Element | 8-Knoten-Hexaeder mit inkompatiblen Moden (Wilson/Taylor), statisch kondensiert – kein Shear-Locking bei Biegung. Alle Voxel gleich ⇒ eine Elementmatrix | `src/core/hex8.ts` |
| Randbedingungen | markierte Dreiecke → freie Voxel-Flächen (Abstand + Normalenrichtung); Last flächengewichtet verteilt; Eigengewicht auf exaktes CAD-Volumen normiert | `src/core/bc.ts` |
| Lagerungen | *Fest*: alle Knoten-Freiheitsgrade gesperrt. *Gleitend* / *Bolzen*: Penalty-Federn k·n nᵀ je Knoten (Flächennormale bzw. radial + axial zur per Eigenwertzerlegung bestimmten Bohrungsachse), matrixfrei und im Multigrid mitvergröbert. Vorab Starrkörper-Check (Rang der 6×6-Gram-Matrix je Bauteil) → klare Meldung bei unzureichender Lagerung | `src/core/supports.ts` |
| Was wäre wenn | linear ⇒ je Knoten werden Spannungstensor und Verschiebung für Eigengewicht und jeden Lastfall gespeichert: σ = ρσ_G + λσ_c. Last λ, Dichte ρ, E-Modul und Druckrichtung lassen sich so exakt umrechnen (gleiches ν vorausgesetzt) | `src/core/whatif.ts` |
| Lasten | Kraft flächengewichtet; Fernlast/Drehmoment RBE3-artig (f_i = w_i·θ×r_i, θ = I⁻¹M); Lagerlast cosinusgewichtet max(0, −n·d) | `src/core/loads.ts` |
| Lagerkräfte | gesperrte Freiheitsgrade: f − K·u; Penalty-Lager: S·u – Summe = Gesamtlast | `src/core/analysis.ts` |
| Schichthaftung | Normal-/Schubspannung auf der Schichtebene: √(max(σn,0)² + 3τ²) ≤ σ_zul·Schichtfaktor (Schubfestigkeit der Fuge = Zugfestigkeit/√3) | `src/core/tensor.ts` |
| Löser | matrixfreies CG, vorkonditioniert mit geometrischem Multigrid (V-Zyklus, Chebyshev-Glätter, dichte Cholesky auf grobem Gitter); Element-Kernel zur Laufzeit generiert | `src/core/fem.ts` |
| Spannungen | Gauß-Punkt-Spannungen auf Knoten extrapoliert und gemittelt, ein Durchgang tangentialer Glättung an der Oberfläche (dämpft Treppenstufen-Artefakte; nie über die Wanddicke hinweg, damit 1-Voxel-Wände ihre Biegespannung behalten) | `src/core/analysis.ts` |
| Bewertung | von Mises; nur eine Zone von 2 „Schnell“-Voxeln um *feste* Lagerungen (≥ 2 gesperrte Achsen) wird ausgeklammert (Kanten-Singularität). Bohrungen, Bolzen, Gleitlager und Lastflächen werden ausgewertet. σ_zul = Festigkeit × Abminderung; Grenzlast löst vM(σ_G + λσ_L) = σ_zul, „empfohlen“ dasselbe mit σ_zul / SF_grün | `src/core/whatif.ts` |

Teile, die nicht mit der Einspannung verbunden sind, werden ignoriert (Warnung).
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
| Steifigkeit | F/δ vs. Balkentheorie | 1,0 % |
| Torsion Vierkantstab | τ_max, Verdrehwinkel vs. Saint-Venant | 0,6 % / 0,3 % |
| Fernlast / Lagerlast | Momentenverhältnis, nur untere Bohrungshälfte belastet, Gesamtkraft exakt | < 1 % |
| achsweise Sperrung | exakter einachsiger Zug; nur eine Achse ⇒ „nicht ausreichend gelagert“ | < 1 % |
| Lastfälle | jeder Lastfall = Einzelrechnung, Hüllkurve = ungünstigster | < 10⁻⁶ |
| Schichthaftung | maßgebend quer zu den Schichten, wirkungslos längs; Torsion mit Schichten quer zur Achse: Schub maßgebend | – |
| Platte mit Bohrung d/W = 0,25 (Zug) | Kerbspannung vs. Heywood, Ort der Schwachstelle | 2,7 % |
| 1-Voxel-Platte unter Biegung | Randspannung vs. Balkentheorie | < 0,1 % |
| Lasche mit Lagerlast | Schwachstelle am Nettoquerschnitt der Bohrung | – |
| Bohrungsauswahl | 6-, 8- und 48-eckige Bohrung komplett aus einem Klick; Bolzen auf Einzelfacette ohne NaN | – |
| Grenzlast / empfohlen | mit Eigengewicht und Schichtkriterium: SF genau 1 bzw. SF_grün | < 10⁻⁶ |

Dazu Element-Tests (Symmetrie, Starrkörpermoden, Patch-Test), Voxelisierung, Import,
Fehlerfälle (u. a. nur ein Bolzen / nur eine Auflage ⇒ „nicht ausreichend gelagert“),
Projektdatei-Round-Trip und Vollständigkeit der Übersetzungen (DE/EN).

## Bekannte Grenzen
- **Scharfe Innenecken** (ohne Radius) sind mathematische Spannungssingularitäten: die Spitzenspannung
  steigt mit feinerem Netz weiter an (Beispiel-Winkel: Schnell 10,5 MPa, feiner 11,9 MPa). Im Zweifel
  „Genau“ verwenden bzw. reale Radien modellieren – mit Verrundung konvergiert das Ergebnis.
- Voxel-Treppenstufen: schräge/runde Flächen werden stufig abgebildet; Wände mit < 2 Voxeln Dicke
  werden gewarnt.
- Feste Einspannung ist ideal starr (Querdehnung behindert) → leicht erhöhte Spannungen direkt an der
  Einspannung; diese Zone wird bei der Bewertung ausgeklammert.
- *Bolzen* hält die ganze Bohrungswand radial und axial fest (auch die Rückseite) – wird Last über die
  Bohrung eingeleitet, ist das zu günstig; dafür die *Lagerlast* verwenden.
- Kerbspannungen an kleinen Bohrungen brauchen genug Würfel über den Radius: im Modus „Schnell“
  (Bohrung Ø10 ≈ 10 Würfel) liegt die Spitze rund 15 % zu niedrig, „Genau“ ≈ 3 %. Im Zweifel
  *Konvergenz prüfen*.
- *Gleitend* ist beidseitig (kein Abheben) und reibungsfrei. Eine breite Auflagefläche verhindert
  dadurch auch das Kippen und wirkt teilweise wie eine Einspannung – für eine echte „gelenkige“
  Lagerung den Bolzen verwenden.
- Materialvergleich und Was-wäre-wenn vernachlässigen Unterschiede in der Querkontraktionszahl ν.
- Schichthaftung: einfaches Festigkeitskriterium mit Pauschalfaktor; die Steifigkeit bleibt isotrop.
- Laufzeit (Desktop): Schnell ≈ 5 s, Genau ≈ 30–60 s.

## Noch nicht enthalten
Infill und Wände, anisotrope Steifigkeit, Kontakt/Abheben, Baugruppen, Knicken, Ermüdung,
Plastizität, TPU, STEP-/Bericht-Export der Ergebnisse.

## Lizenzen
three.js (MIT), Preact (MIT), occt-import-js (LGPL-2.1, OpenCascade) – siehe `node_modules/*/LICENSE`.
