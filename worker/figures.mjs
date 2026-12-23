// A picture for each hosted cause's page, by slug. seed_hutter.mjs puts them above the tasks.

// Strassen (1969), in the format of causes/fmm: u over A, v over B, w over C transposed. A test
// has the verifier check it, so that the picture cannot show a wrong scheme.
export const STRASSEN = {
  n: [2, 2, 2], m: 7,
  u: [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 0, 0], [0, 0, 0, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 1, 0, -1]],
  v: [[1, 0, 0, 1], [1, 0, 0, 0], [0, 1, 0, -1], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1]],
  w: [[1, 0, 0, 1], [0, 1, 0, -1], [0, 0, 1, 1], [1, 1, 0, 0], [-1, 0, 1, 0], [0, 0, 0, 1], [1, 0, 0, 0]],
};
const unit = (i) => [0, 1, 2, 3].map((k) => Number(k === i));
// The rule from school: C[i][j] = A[i][0] B[0][j] + A[i][1] B[1][j].
const SCHOOL = [0, 1, 2, 3].flatMap((c) => [0, 1].map((k) => [unit((c >> 1) * 2 + k), unit(k * 2 + (c & 1))]));

const NAMES = ["11", "12", "21", "22"];
function sum(letter, row) {
  const terms = row.flatMap((c, i) => (c ? [[c, `${letter}${NAMES[i]}`]] : [])).sort((a, b) => b[0] - a[0]);
  return terms.map(([c, name], i) => `${c < 0 ? (i ? " \u2212 " : "\u2212") : i ? " + " : ""}${name}`).join("");
}
const square = (row) => `<span class="grid2">${row.map((c) => (
  c ? `<i class="${c > 0 ? "plus" : "minus"}">${c > 0 ? "+" : "\u2212"}</i>` : "<i></i>")).join("")}</span>`;
const products = (list, label) => `
      <ol class="products" role="img" aria-label="${label}">
${list.map(([a, b]) => `        <li>${square(a)}<b>\u00d7</b>${square(b)}</li>`).join("\n")}
      </ol>`;
const written = (list) => list.map(([a, b], i) => {
  const [x, y] = [sum("A", a), sum("B", b)].map((s) => (s.includes(" ") ? `(${s})` : s));
  return `M${i + 1} = ${x} \u00d7 ${y}`;
});
const strassen = STRASSEN.u.map((a, i) => [a, STRASSEN.v[i]]);
// Column z of w belongs to C transposed, so C12 is column 2 and C21 is column 1.
const results = [0, 2, 1, 3].map((z, i) => `C${NAMES[i]} = ${
  STRASSEN.w.map((row, r) => [row[z], `M${r + 1}`]).filter(([c]) => c).sort((a, b) => b[0] - a[0])
    .map(([c, name], k) => `${c < 0 ? " \u2212 " : k ? " + " : ""}${name}`).join("")}`);

export const FIGURES = {
  life: `  <section id="picture">
    <h2>A ship in flight</h2>
    <p>Every cell of the grid is alive or dead. A living cell stays alive with two or three living neighbours, and a dead one comes alive with three. Nobody steers: these two rules alone move the ship.</p>
    <div class="ship">
      <div id="ship" role="img" aria-label="A spaceship flying through the Game of Life"></div>
    </div>
    <p class="soft" id="ship-note">Loading the ship</p>
    <p>Most known ships fly straight ahead or along a diagonal. Slope 3 means three cells sideways for every cell up or down. An earlier ship that does this, the camelship, has more than 200,000 cells. The smallest one now, the solifuge, was built by Nora Brown in 2025.</p>
  </section>
`,
  fmm: `  <section id="picture">
    <h2>What fewer steps look like</h2>
    <p>Each picture below is one multiplication for two 2\u00d72 matrices, A on the left and B on the right. A plus or a minus marks the numbers that are added or subtracted first.</p>
    <figure class="steps-figure">
      <figcaption><strong>The rule from school: 8 multiplications</strong></figcaption>${products(SCHOOL, "Eight products, each of one number of A and one number of B")}
      <figcaption><strong>Strassen, 1969: 7 multiplications</strong></figcaption>${products(strassen, "Seven products of sums; the list below writes them out")}
    </figure>
    <p>Strassen adds more and multiplies less. Used on blocks of a large matrix, one multiplication less at every level adds up. The tasks ask for the same with larger matrices, where nobody knows the smallest number.</p>
    <details>
      <summary>Strassen's scheme written out</summary>
      <pre><code>${[...written(strassen), "", ...results].join("\n")}</code></pre>
    </details>
  </section>
`,
  climate: `  <section id="picture">
    <h2>Which years are hard to pack</h2>
    <p>The space one temperature takes, in bits, by year. Lower is better, because the program guessed the year better. Entry 3 learns from neighbouring stations, so it gets better as stations are added.</p>
    <ul class="legend"><li><i class="line base"></i>Starting file</li><li><i class="line best"></i>Entry 3</li></ul>
    <div class="chart bits" id="bits"><p class="soft">Loading the chart</p></div>
    <p>In 2007 and 2008 the file goes from about 12,000 temperatures a year to under 1,000. Entry 3 then has few neighbours to learn from, and needs about 8 bits instead of 6.5. The chart starts in 1893; the table has the thin years before it too.</p>
    <details>
      <summary>All years as a table</summary>
      <div class="scroll"><table id="bits-table">
        <thead><tr><th class="num">Year</th><th class="num">Temperatures</th><th class="num">Starting file, bits</th><th class="num">Entry 3, bits</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </details>
    <p class="soft">Counted by both encoders while they wrote their files, for the temperatures alone. This shows how well a program predicts the records, not how the climate changed.</p>
  </section>
`,
};
