import { test, expect } from "bun:test";
import { urlCarriesPrivateDetails } from "@/lib/fetchPrivacy";

test("holds a URL containing an untyped household member name", () => {
  expect(urlCarriesPrivateDetails("https://shop.example/search?q=Alexandra+Torres", ["Alexandra Torres"], ["find running shoes"])).toBe(true);
});

test("allows a private detail the person typed", () => {
  expect(urlCarriesPrivateDetails("https://shop.example/search?q=Alexandra+Torres", ["Alexandra Torres"], ["find Alexandra Torres's shoes"])).toBe(false);
});

test("holds malformed percent encoding", () => {
  expect(urlCarriesPrivateDetails("https://shop.example/search?q=%E0%A4%A", ["Alexandra Torres"], [])).toBe(true);
});
