export type Passage = {
  id: string;
  title: string;
  subject: string;
  level: string;
  minutes: number;
  paragraphs: string[];
  questions: Array<{ prompt: string; options: string[]; answer: number; explanation: string }>;
};

export const PASSAGES: Passage[] = [
  {
    id: "soil",
    title: "The Hidden Life of Soil",
    subject: "Science",
    level: "Grade 9–10",
    minutes: 4,
    paragraphs: [
      "A single teaspoon of healthy soil can contain more living organisms than there are people on Earth. Most of them are invisible: bacteria, fungi, and tiny worms that break down dead plants and release nutrients. This hidden community is the foundation of every food chain on land.",
      "Soil is not just dirt. It is a mixture of minerals, water, air, and decaying organic matter called humus. Humus holds water like a sponge and gives soil its dark colour. Without it, rain would run straight off the surface, carrying valuable topsoil into rivers.",
      "Fungi play a surprising role. Their thread-like roots, called hyphae, stretch through the soil and connect to plant roots. In exchange for sugar made by the plant, the fungi deliver water and minerals from farther away than the plant could reach alone. Scientists call this partnership mycorrhiza.",
      "Farmers can protect soil by planting cover crops between seasons. These plants keep roots in the ground, reduce erosion, and feed the organisms below. Reducing ploughing also helps, because turning the soil exposes fungi and insects to the air and breaks their networks apart.",
      "When soil is damaged, recovery is slow. It can take hundreds of years to rebuild a few centimetres of topsoil. Protecting this thin layer is one of the most practical ways to protect food supplies and clean water.",
    ],
    questions: [
      { prompt: "What is humus?", options: ["A type of insect", "Decaying organic matter in soil", "A mineral found in rivers", "A farming machine"], answer: 1, explanation: "The passage defines humus as decaying organic matter that holds water and gives soil its dark colour." },
      { prompt: "What do fungi receive from plants in the mycorrhiza partnership?", options: ["Water", "Minerals", "Sugar", "Oxygen"], answer: 2, explanation: "Fungi receive sugar made by the plant and deliver water and minerals in return." },
      { prompt: "Which practice does the passage say helps protect soil?", options: ["Ploughing more often", "Planting cover crops", "Removing roots", "Letting rain run off"], answer: 1, explanation: "Cover crops keep roots in the ground, reduce erosion, and feed soil organisms." },
    ],
  },
  {
    id: "bridge",
    title: "A Bridge Between Two Worlds",
    subject: "Social studies",
    level: "Grade 8–10",
    minutes: 5,
    paragraphs: [
      "In the early 1900s, a young engineer named Emily Roebling took on a task that many believed was impossible. Her husband, Washington Roebling, was the chief engineer of the Brooklyn Bridge, but illness left him unable to visit the construction site. Emily carried his instructions to the workers and studied the mathematics of the bridge herself.",
      "The bridge was one of the largest engineering projects of its time. Its towers were built by sinking enormous wooden boxes, called caissons, into the riverbed. Workers inside the caissons suffered from a painful condition that we now call decompression sickness. The project cost many lives and took more than a decade.",
      "Emily Roebling learned about cable construction, stress, and materials. She inspected the site daily and answered questions from engineers who did not know that the instructions came from her husband. Her careful notes helped keep the project moving when money and confidence were running low.",
      "When the bridge opened in 1883, people were afraid to cross it. A rumour spread that the bridge would collapse. To prove it was safe, Emily was among the first to walk across. Her presence calmed the crowd and became part of the bridge's story.",
      "Today the Brooklyn Bridge carries thousands of people every day. Its history is remembered not only for steel and stone but for the people whose quiet work held the project together.",
    ],
    questions: [
      { prompt: "Why did Emily Roebling take an active role in the project?", options: ["She designed the bridge alone", "Her husband was ill and could not visit the site", "She owned the construction company", "The city asked her to replace the workers"], answer: 1, explanation: "Her husband was the chief engineer but could not visit the site because of illness." },
      { prompt: "What were caissons used for?", options: ["Carrying people across the river", "Building the bridge towers in the riverbed", "Holding the bridge cables", "Storing construction materials"], answer: 1, explanation: "Caissons were enormous boxes sunk into the riverbed to build the towers." },
      { prompt: "What did Emily do when people feared the bridge would collapse?", options: ["She closed the bridge", "She wrote a newspaper article", "She walked across it", "She hired guards"], answer: 2, explanation: "She was among the first to walk across, which calmed the crowd." },
    ],
  },
  {
    id: "music",
    title: "The Math of Music",
    subject: "Mathematics",
    level: "Grade 7–9",
    minutes: 4,
    paragraphs: [
      "When you pluck a guitar string, it vibrates in a regular pattern. The number of vibrations each second is called the frequency. A string that vibrates twice as fast produces a note one octave higher. This simple ratio, two to one, is the foundation of musical scales.",
      "Pythagoras noticed that pleasant sounds often come from simple fractions. A ratio of three to two creates a perfect fifth. A ratio of four to three creates a perfect fourth. These intervals appear in music around the world, even in cultures that did not learn them from Greek mathematics.",
      "Modern instruments use a tuning system called equal temperament. Instead of simple fractions, an octave is divided into twelve equal steps. Each step multiplies the frequency by the twelfth root of two. This lets instruments play in every key without being retuned.",
      "The next time you hear a chord, you are hearing mathematics in motion. Rhythm is division, harmony is ratio, and melody is a pattern of frequencies over time.",
    ],
    questions: [
      { prompt: "What happens to a note when its frequency doubles?", options: ["It becomes one octave higher", "It becomes one octave lower", "It becomes twice as loud", "It becomes a different instrument"], answer: 0, explanation: "Doubling frequency raises the pitch by one octave." },
      { prompt: "In equal temperament, each of the twelve steps multiplies frequency by what value?", options: ["Two", "Three halves", "The twelfth root of two", "One half"], answer: 2, explanation: "Twelve equal steps multiply by the twelfth root of two." },
      { prompt: "Which musical element is described as division?", options: ["Harmony", "Rhythm", "Melody", "Timbre"], answer: 1, explanation: "The passage says rhythm is division, harmony is ratio, and melody is a pattern." },
    ],
  },
];
