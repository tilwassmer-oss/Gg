# PrintCheck – Festigkeits-Check für 3D-Druckteile

Web-App, mit der Maker ohne FEM-Kenntnisse prüfen können, ob ein 3D-Druckteil eine Last aushält
und wo es zuerst versagt. Läuft komplett im Browser – keine Installation, kein Server, keine Uploads.

**Bedienung:** Modell laden (STL/STEP/OBJ/3MF, mm) → Material wählen → Fläche(n) *fest einspannen* →
Fläche(n) mit *Last in kg* belegen → *Berechnen*. Ergebnis: Ampel, Sicherheitsfaktor,
„Hält bis ca. X kg“ und die markierte Schwachstelle.

> ⚠️ Abschätzung: Das Teil wird als massiv und isotrop angenommen. Druckrichtung, Schichthaftung,
> Infill und Wände werden (noch) nicht berücksichtigt – dafür gibt es den konservativen
> Abminderungsfaktor in der Materialtabelle.

## Entwicklung

```bash
npm install
npm run dev        # Entwicklungsserver
npm test           # Rechenkern-Tests inkl. Handrechnungen (~1 min)
npm run build      # statische Seite nach dist/
npm run preview    # gebaute Seite lokal ansehen
node e2e/smoke.mjs http://localhost:4173/ /tmp   # Browser-End-to-End-Test (Playwright)
```

Deployment: GitHub Actions (`.github/workflows/ci.yml`) testet jeden Push und veröffentlicht den
Default-Branch auf GitHub Pages (Repo-Einstellung *Pages → Source: GitHub Actions*).

## Rechenverfahren

| Schritt | Umsetzung | Datei |
|---|---|---|
| Voxelisierung | Strahl-Paritätstest je Gitter-Säule; Voxelgröße aus Zielanzahl (Schnell ≈ 25 k, Genau ≈ 200 k), an die dünnste Abmessung angepasst | `src/core/voxelize.ts` |
| Element | 8-Knoten-Hexaeder mit inkompatiblen Moden (Wilson/Taylor), statisch kondensiert – kein Shear-Locking bei Biegung. Alle Voxel gleich ⇒ eine Elementmatrix | `src/core/hex8.ts` |
| Randbedingungen | markierte Dreiecke → freie Voxel-Flächen (Abstand + Normalenrichtung); Last flächengewichtet verteilt; Eigengewicht auf exaktes CAD-Volumen normiert | `src/core/bc.ts` |
| Löser | matrixfreies CG, vorkonditioniert mit geometrischem Multigrid (V-Zyklus, Chebyshev-Glätter, dichte Cholesky auf grobem Gitter); Element-Kernel zur Laufzeit generiert | `src/core/fem.ts` |
| Spannungen | Gauß-Punkt-Spannungen auf Knoten extrapoliert und gemittelt, tangentiale Glättung an der Oberfläche (entfernt Treppenstufen-Artefakte) | `src/core/analysis.ts` |
| Bewertung | von Mises; Zone von 2 „Schnell“-Voxeln um Einspannungen/Lastflächen wird ausgeklammert (Singularitäten); σ_zul = Festigkeit × Abminderung; „hält bis“ löst vM(σ_G + λσ_L) = σ_zul | `src/core/evaluate.ts` |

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

Dazu Element-Tests (Symmetrie, Starrkörpermoden, Patch-Test), Voxelisierung, Import,
Fehlerfälle und Vollständigkeit der Übersetzungen (DE/EN).

## Bekannte Grenzen
- **Scharfe Innenecken** (ohne Radius) sind mathematische Spannungssingularitäten: die Spitzenspannung
  steigt mit feinerem Netz weiter an (Beispiel-Winkel: Schnell 9,2 MPa, Genau 11,3 MPa). Im Zweifel
  „Genau“ verwenden bzw. reale Radien modellieren – mit Verrundung konvergiert das Ergebnis.
- Voxel-Treppenstufen: schräge/runde Flächen werden stufig abgebildet; Wände mit < 2 Voxeln Dicke
  werden gewarnt.
- Feste Einspannung ist ideal starr (Querdehnung behindert) → leicht erhöhte Spannungen direkt an der
  Einspannung; diese Zone wird bei der Bewertung ausgeklammert.
- Laufzeit (Desktop): Schnell ≈ 5 s, Genau ≈ 30–60 s.

## Nicht in Version 1
Druckeinflüsse (Druckrichtung, Schichthaftung, Infill, Wände – wichtigste Erweiterung für v2),
Schraubenlöcher als Lager, lose Auflage, Kontakt, Baugruppen, Knicken, Ermüdung, Plastizität, TPU.

## Lizenzen
three.js (MIT), Preact (MIT), occt-import-js (LGPL-2.1, OpenCascade) – siehe `node_modules/*/LICENSE`.
