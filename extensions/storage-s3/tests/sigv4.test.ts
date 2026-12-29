/**
 * The worked examples AWS publishes for S3 ("Signature Calculations for the Authorization Header"),
 * with its documentation-only credentials.
 */

import { expect, test } from "bun:test";
import { encodeKey, encodeQuery, signRequest } from "../src/sigv4.ts";

const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const HOST = "https://examplebucket.s3.amazonaws.com";

test.each([
  {
    expected: "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    headers: { Range: "bytes=0-9" },
    method: "GET",
    name: "GET object",
    payloadHash: EMPTY,
    url: `${HOST}/test.txt`,
  },
  {
    expected: "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
    headers: {
      Date: "Fri, 24 May 2013 00:00:00 GMT",
      "x-amz-storage-class": "REDUCED_REDUNDANCY",
    },
    method: "PUT",
    name: "PUT object",
    payloadHash: "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    url: `${HOST}/${encodeKey("test$file.text")}`,
  },
  {
    expected: "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    headers: {},
    method: "GET",
    name: "list objects",
    payloadHash: EMPTY,
    url: `${HOST}/?${encodeQuery({ prefix: "J", "max-keys": "2" })}`,
  },
])("$name", async ({ expected, headers, method, payloadHash, url }) => {
  const signed = await signRequest({
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
    date: new Date("2013-05-24T00:00:00Z"),
    headers,
    method,
    payloadHash,
    region: "us-east-1",
    url: new URL(url),
  });
  expect(signed.authorization).toEndWith(`Signature=${expected}`);
  expect(signed.authorization).toContain(
    "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
  );
});

test("a key and a query are encoded as they are signed", () => {
  expect(encodeKey("a b/(1)*'!é+.jpg")).toBe("a%20b/%281%29%2A%27%21%C3%A9%2B.jpg");
  expect(new URL(`${HOST}/${encodeKey("(1)*'!.jpg")}`).pathname).toBe("/%281%29%2A%27%21.jpg");
  expect(encodeQuery({ b: "x/y", a: "1 2" })).toBe("a=1%202&b=x%2Fy");
});
