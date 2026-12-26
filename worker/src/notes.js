// Written by worker/seed_hutter.mjs from causes/*/notes.json. What an entry changed, by the sha256
// of its bundle: entry numbers are different in every database.
export default {
  "6d52f2b2fabac52040eda5d2daeaf8022f7172d60c704c8b2e74f745542bf2f4": [
    "The starting file guesses each month from the station's own past. This entry also looks at the other stations: a warm month is usually warm for the whole neighbourhood, so what the 32 nearest stations measured in the same month says a lot about the next one.",
    "It keeps learning, station by station, how far to trust each neighbour. The unpacking program grew from 2,544 to 13,425 bytes, but the data shrank from 1,996,147 to 1,368,155."
  ],
  "97986d8081082eef06763359990950a4f8e4fca2f2feaf90da8319cfb27ff695": [
    "The start was not the catalogue's scheme for 9x11x11 but its scheme for the next larger format, 9x11x12, with 756 multiplications (file known/ganador1/9x11x12_m756_ZT.json, MIT License, Copyright (c) 2025 Andrew Perminov). Deleting one column of the second matrix and of the result leaves a scheme for 9x11x11. Products that became zero were dropped, which left 744.",
    "From there a flip walk: two products that share a factor are rewritten, products that share two factors are merged, and when the count has not fallen for a while two products are split into three so that the walk can go on. Splitting every few thousand tries, not every few million, made the difference: the count stood at 724 for 15 minutes with rare splits, and fell to 717 within 14 minutes of frequent ones.",
    "Two days earlier DzialoC had posted another scheme with 717 multiplications in issue 39 of the catalogue, which this run did not know about. This entry levels with it and is a different scheme. The record is for coefficients -1, 0 and 1: with fractions, 702 is published."
  ],
  "16f698c64c7b61009c75a9a5ad870bde68c95700518b639b202819b0005a3b5f": [
    "The same walk, continued from the scheme with 717. It reached 716 after 24 seconds, and two other processes reached 716 from schemes with 718. That is one below the 717 that DzialoC posted in issue 39 of the catalogue on 2026-12-23.",
    "Then it stood: 30 minutes on 8 processes and one more hour on 6 gave no scheme with 715. Two processes that started from the catalogue's own scheme with 721, with the same frequent splits, did not fall in that hour either, so the other start mattered and not only the splits."
  ],
  "80cce293834833c396b5c9fe0f5112e3cc49c394a931948b695904a6b7b1dd1e": [
    "The first accepted entry made the model file 8,988 bytes smaller. A packed file like this one is unpacked by a program that keeps guessing the next number, and good guesses take less space to correct. This entry guesses better by looking at more of the numbers around each one. The unpacking program grew by 5,572 bytes, but the data shrank by 14,560.",
    "The file counts twice, so this takes 17,976 bytes off the prize total. Most of the way to the next prize step is still ahead."
  ],
  "0a11ed7e7fa12ffab60efb992e3f31b384b2103409619741544aea958c9808e7": [
    "This entry made the file 49,614 bytes smaller than the one before, more than five times the first step. It guesses each number from many earlier rows that resemble the current one, and a small network that learns while it unpacks weighs those guesses.",
    "The starting file saves space with a trick: it tucks 20,349 bytes into the order of the rows of some tables. This entry stores those bytes directly, with its better guesses, and rebuilds the order of the rows from them. The unpacking program became 784 bytes smaller as well.",
    "The file counts twice, so this takes another 99,228 bytes off the prize total."
  ],
  "285ad2226e6ff3fcc63b47b5482430a1ae5912e04f78e092eb299669a57360d6": [
    "The entry before looked for similar rows only to guess the numbers inside a row. This one also uses them for the factor that each row is multiplied by: rows that look alike have similar factors. In four of the layers the position of a row already says which rows it resembles, so good guesses start with its first number.",
    "The unpacking program grew by 590 bytes and the data shrank by 2,142. On our laptop unpacking also takes about a quarter less time, partly because rows that look hopeless are dropped from the search earlier."
  ],
  "5f8e0ab7dac376c2bf542c30dda35b36b8c5eff255e46a52d9e6f8b176355b90": [
    "This entry removes a shortcut: rows that look hopeless at first now stay in the search. A few of them turn out to be useful, which saves 67 bytes of data, and the unpacking program needs 76 bytes less without the shortcut. In exchange it has more rows to search."
  ],
  "b9de45ff89487df85f81ab2c8fcd863cc47d53d278cebaff754c3845ba8bfa8a": [
    "The first accepted entry for this file that is not from the host's account. It changes three constants of the third step and nothing else: how fast one of the two predictions forgets, how sharply the two are weighed against each other, and how fast the guess of plus or minus learns. The data shrank by 212 bytes against the third step, and the program kept its size.",
    "It does not contain the change of the fourth step. Whether the two add up is open."
  ],
  "88df640fde6f73ede3564c192d4d85dc4b8109f4eebbac2f63cfd19f93a57b14": [
    "The starting file writes every weight with 4 bits, and sets the step of each group of 128 weights by its largest weight. This entry picks the step that changes the layer's output least, which often cuts off the few largest weights. With that, three groups in four get by with 3 bits.",
    "Each group has 2, 3 or 4 bits. Starting from 4 everywhere, the cheapest groups go down one step at a time until the error reaches the bound: 18,170 of 24,576 groups end at 3 bits, 34 at 2. The data shrank from 1,622,016 to 1,330,208 bytes, the unpacking program from 470 to 413.",
    "Steps and bits were fitted to both public sets of inputs, so on other text the error is somewhat higher than the 0.02099 measured here. It was not measured on a third set."
  ],
  "bd292ca9f509062f10fee515817673d9376fb8eac4d573c209b6253107a0216b": [
    "The data is coded with a trellis of 512 states, which chooses the levels of a whole row at once, and then packed by a small model that guesses each bit from the ones before it. The unpacking program has 3,986 bytes. Together that is 2.1 bits per weight, against 4.13 for the starting file.",
    "The entry was fitted to set A and its step size chosen on set B, so its error is 0.0185 on A and 0.02099 on B, just under the bound. On set C, six books it never saw (see \"How much room there is\" in the README), its error is 0.02137, 1.7% over the bound; the starting file has 0.0209 there. GPTQ fitted on A reaches 0.0213 on C with 978,782 bytes for its codes alone.",
    "So on new text this entry is about as accurate as GPTQ in about 15% fewer bytes, not as accurate as 4-bit rounding in half. Set C was made with moments.py; the same run gave set B's error to six digits."
  ]
};

// What did not help, by the GitHub id of whoever tried it.
export const attempts = {
  "84448966": [
    {
      "kind": "Dead end",
      "cause": "climate",
      "title": "Learning from the data which stations are alike",
      "date": "2026-12-23"
    },
    {
      "kind": "Dead end",
      "cause": "climate",
      "title": "A map with 4 or 5 dimensions, or one for each season",
      "date": "2026-12-23"
    },
    {
      "kind": "Dead end",
      "cause": "climate",
      "title": "Working backwards in time",
      "date": "2026-12-23"
    },
    {
      "kind": "Dead end",
      "cause": "hutter",
      "title": "General-purpose compressors on the unpacked weights",
      "date": "2026-12-22"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Training the start values of the network in advance",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "A larger network, or two of them",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "More links between the magnitudes of two tensors",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Coding the layers in another order",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Another way to find similar rows",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Less searching and fewer updates, to save time",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "The scale of a row as a hint about its weights",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Traces of the random numbers that training started from",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Computing the rotary table instead of storing it",
      "date": "2026-12-23"
    },
    {
      "kind": "Tried",
      "cause": "hutter",
      "title": "Compiling the decoder for speed",
      "date": "2026-12-23"
    },
    {
      "kind": "Dead end",
      "cause": "life",
      "title": "Running the block-trail cleanup of the 1,414-cell ship earlier or later",
      "date": "2026-12-24"
    },
    {
      "kind": "Dead end",
      "cause": "life",
      "title": "Running the tail of the 1,414-cell ship earlier or later",
      "date": "2026-12-24"
    },
    {
      "kind": "Tried",
      "cause": "life",
      "title": "Delaying the three end groups of the 1,414-cell ship together",
      "date": "2026-12-24"
    },
    {
      "kind": "Tried",
      "cause": "life",
      "title": "Shorter streams of gliders in the 1,414-cell ship",
      "date": "2026-12-24"
    },
    {
      "kind": "Tried",
      "cause": "life",
      "title": "Another known cleanup for the block trail",
      "date": "2026-12-24"
    },
    {
      "kind": "Tried",
      "cause": "quantize",
      "title": "Groups with 2 bits next to 3 and 4",
      "date": "2026-12-24"
    }
  ]
};

// Hosted causes, by the GitHub id of the host: a login can be renamed and then taken by somebody else.
export const hosts = {
  "84448966": [
    {
      "slug": "bestknown",
      "title": "Beat a number in a public record table"
    },
    {
      "slug": "climate",
      "title": "Pack a century of US temperatures"
    },
    {
      "slug": "fmm",
      "title": "Multiply small matrices in fewer steps"
    },
    {
      "slug": "life",
      "title": "Build a smaller slope-3 spaceship"
    },
    {
      "slug": "rounds",
      "title": "Plan shorter service rounds"
    }
  ]
};
