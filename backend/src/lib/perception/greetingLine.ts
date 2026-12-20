import type { DayPart } from "@/lib/conversationOpening";

type Template = (name: string | null) => string;

const en: Record<DayPart, Template[]> = {
  morning: [
    (n) => (n ? `Good morning, ${n}.` : "Good morning."),
    (n) => (n ? `Morning, ${n}.` : "Morning."),
    (n) => (n ? `Hi ${n}, good morning.` : "Good morning."),
    (n) => (n ? `Hello ${n}, good morning.` : "Good morning."),
  ],
  afternoon: [
    (n) => (n ? `Good afternoon, ${n}.` : "Good afternoon."),
    (n) => (n ? `Afternoon, ${n}.` : "Afternoon."),
    (n) => (n ? `Hi ${n}, good afternoon.` : "Good afternoon."),
    (n) => (n ? `Hello ${n}, good afternoon.` : "Good afternoon."),
  ],
  evening: [
    (n) => (n ? `Good evening, ${n}.` : "Good evening."),
    (n) => (n ? `Evening, ${n}.` : "Evening."),
    (n) => (n ? `Hi ${n}, good evening.` : "Good evening."),
    (n) => (n ? `Hello ${n}, good evening.` : "Good evening."),
  ],
  night: [
    (n) => (n ? `Good evening, ${n}.` : "Good evening."),
    (n) => (n ? `Hello, ${n}.` : "Hello."),
    (n) => (n ? `Hi ${n}.` : "Hi."),
    (n) => (n ? `Hey ${n}.` : "Hey."),
  ],
};

const es: Record<DayPart, Template[]> = {
  morning: [
    (n) => (n ? `Buenos días, ${n}.` : "Buenos días."),
    (n) => (n ? `Hola ${n}, buenos días.` : "Buenos días."),
    (n) => (n ? `${n}, buenos días.` : "Buenos días."),
    (n) => (n ? `Qué tal ${n}, buenos días.` : "Qué tal."),
  ],
  afternoon: [
    (n) => (n ? `Buenas tardes, ${n}.` : "Buenas tardes."),
    (n) => (n ? `Hola ${n}, buenas tardes.` : "Buenas tardes."),
    (n) => (n ? `${n}, buenas tardes.` : "Buenas tardes."),
    (n) => (n ? `Qué tal ${n}, buenas tardes.` : "Qué tal."),
  ],
  evening: [
    (n) => (n ? `Buenas noches, ${n}.` : "Buenas noches."),
    (n) => (n ? `Hola ${n}, buenas noches.` : "Buenas noches."),
    (n) => (n ? `${n}, buenas noches.` : "Buenas noches."),
    (n) => (n ? `Qué tal ${n}, buenas noches.` : "Qué tal."),
  ],
  night: [
    (n) => (n ? `Buenas noches, ${n}.` : "Buenas noches."),
    (n) => (n ? `Hola, ${n}.` : "Hola."),
    (n) => (n ? `Hola ${n}.` : "Hola."),
    (n) => (n ? `Hey ${n}.` : "Hey."),
  ],
};

export function greetingLine(input: {
  name: string | null;
  dayPart: DayPart;
  locale: string;
  variant: number;
}): string {
  const table = input.locale === "es" ? es : en;
  const index = ((input.variant % 4) + 4) % 4;
  const greetings = table[input.dayPart];
  return (greetings[index] ?? greetings[0] ?? ((name) => name ?? ""))(input.name);
}
