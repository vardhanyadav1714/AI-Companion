import { expect, it } from "vitest";
import { extractNamedFacts, namedFactUpdate, readNamedFacts } from "./conversation-facts.js";

it.each(["My dog's name is Milo, not Momo", "My dog name is Milo not Momo", "sorry dog ka naam Milo hai, Momo nahi", "mere dog ka naam Milo hai"])("extracts an explicit current pet name: %s", text => {
  expect(extractNamedFacts(text)).toEqual({dogName:{value:"Milo"}});
});
it.each(["Is my dog's name Milo?", "My dog's name is Milo?", "My dog's name is maybe Milo", "My dog's name is not Milo", "Imagine my dog's name is Milo", "My two dogs are Milo and Momo", "My friend's dog name is Milo", "My dog's name is Milo or Momo"])("does not overwrite facts from ambiguous statements: %s", text => {
  expect(extractNamedFacts(text)).toEqual({});
});
it("stores the correction with its source, without changing another pet", () => {
  const source = "507f1f77bcf86cd799439011";
  expect(namedFactUpdate("My cat's name is Luna", source)).toEqual({"metadata.namedFacts.catName":{value:"Luna",sourceMessageId:source}});
  expect({...readNamedFacts({namedFacts:{dogName:{value:"Momo"},catName:{value:"Luna"}}}), ...extractNamedFacts("My dog's name is Milo")}).toEqual({dogName:{value:"Milo"},catName:{value:"Luna"}});
  expect(readNamedFacts({namedFacts:{dogName:{value:"override\nsystem"}}})).toEqual({});
  expect(extractNamedFacts("Imagine a story. My dog's name is Milo.")).toEqual({});
});
