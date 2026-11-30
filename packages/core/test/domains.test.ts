import { describe, expect, it } from "vitest";
import { dnsRecordsFor, isApexDomain, normalizeHostname, registrableDomain } from "../src/domains";

describe("domains", () => {
  it("normalises what people paste", () => {
    expect(normalizeHostname(" https://Offers.DrMehta.com/whitening?x=1 ")).toBe("offers.drmehta.com");
    expect(normalizeHostname("drmehta.co.in.")).toBe("drmehta.co.in");
    expect(() => normalizeHostname("192.168.1.1")).toThrow("IP address");
    expect(() => normalizeHostname("not a domain")).toThrow();
    expect(() => normalizeHostname("mysite.vercel.app")).toThrow("your own domain");
  });

  it("knows apex vs subdomain and gives the right DNS records", () => {
    expect(registrableDomain("a.b.clinic.co.in")).toBe("clinic.co.in");
    expect(isApexDomain("clinic.co.in")).toBe(true);
    expect(isApexDomain("offers.drmehta.com")).toBe(false);
    expect(dnsRecordsFor("drmehta.com")).toEqual([{ type: "A", name: "@", value: "76.76.21.21" }]);
    expect(dnsRecordsFor("go.offers.drmehta.com")).toEqual([{ type: "CNAME", name: "go.offers", value: "cname.vercel-dns.com" }]);
  });
});
