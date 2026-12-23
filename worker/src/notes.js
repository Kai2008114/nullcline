// Written by worker/seed_hutter.mjs from causes/*/notes.json. What an entry changed, by the sha256
// of its bundle: entry numbers are different in every database.
export default {
  "6d52f2b2fabac52040eda5d2daeaf8022f7172d60c704c8b2e74f745542bf2f4": [
    "The starting file guesses each month from the station's own past. This entry also looks at the other stations: a warm month is usually warm for the whole neighbourhood, so what the 32 nearest stations measured in the same month says a lot about the next one.",
    "It keeps learning, station by station, how far to trust each neighbour. The unpacking program grew from 2,544 to 13,425 bytes, but the data shrank from 1,996,147 to 1,368,155."
  ],
  "80cce293834833c396b5c9fe0f5112e3cc49c394a931948b695904a6b7b1dd1e": [
    "The first accepted entry made the model file 8,988 bytes smaller. A packed file like this one is unpacked by a program that keeps guessing the next number, and good guesses take less space to correct. This entry guesses better by looking at more of the numbers around each one. The unpacking program grew by 5,572 bytes, but the data shrank by 14,560.",
    "The file counts twice, so this takes 17,976 bytes off the prize total. Most of the way to the next prize step is still ahead."
  ],
  "0a11ed7e7fa12ffab60efb992e3f31b384b2103409619741544aea958c9808e7": [
    "This entry made the file 49,614 bytes smaller than the one before, more than five times the first step. It guesses each number from many earlier rows that resemble the current one, and a small network that learns while it unpacks weighs those guesses.",
    "The starting file saves space with a trick: it tucks 20,349 bytes into the order of the rows of some tables. This entry stores those bytes directly, with its better guesses, and rebuilds the order of the rows from them. The unpacking program became 784 bytes smaller as well.",
    "The file counts twice, so this takes another 99,228 bytes off the prize total."
  ]
};
