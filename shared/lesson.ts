export type Source = { id: string; title: string; text: string };
export type Hit = Source & { score: number };
export type Search = (query: string) => Promise<Hit[]>;

export class LessonError extends Error {}
