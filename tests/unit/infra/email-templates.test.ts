import { describe, expect, it } from "vitest";
import { renderOutboxEmail } from "@/infra/email";

const ORIGIN = "https://alianca.example/";
const XSS_GROUP = `<script>alert(1)</script> & "Mesa" 'Forte'`;
const XSS_NAME = `<b>Ana</b> & "Bia" 'Caio'`;

function expectEscapedHtml(html: string) {
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<b>");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&amp;");
  expect(html).toContain("&quot;");
  expect(html).toContain("&#39;");
}

describe("renderOutboxEmail", () => {
  it("renders cycle_open with PT-BR copy, timezone-formatted deadline, escaped HTML, and /mural CTA", () => {
    const rendered = renderOutboxEmail(
      "cycle_open",
      {
        group_name: XSS_GROUP,
        cycle_number: 3,
        closes_at: "2027-01-18T03:00:00.000Z", // 2027-01-18 00:00 in America/Sao_Paulo
        timezone: "America/Sao_Paulo",
      },
      ORIGIN,
    );

    expect(rendered.subject).toBe("Janela aberta para o check-in da quinzena");
    expect(rendered.text).toContain("quinzena 3");
    expect(rendered.text).toContain(XSS_GROUP);
    expect(rendered.text).toContain("18/01");
    expect(rendered.text).toContain("00:00");
    expect(rendered.text).toContain("https://alianca.example/mural");
    expect(rendered.text).not.toContain("example//mural");
    expectEscapedHtml(rendered.html);
    expect(rendered.html).toContain('href="https://alianca.example/mural"');
    expect(rendered.subject).not.toContain("—");
    expect(rendered.text).not.toContain("!");
  });

  it("formats non-default timezones with h23 hours (00:00, not 24:00)", () => {
    const midnight = renderOutboxEmail(
      "cycle_open",
      {
        group_name: "NY Group",
        cycle_number: 1,
        closes_at: "2027-01-18T05:00:00.000Z", // 2027-01-18 00:00 EST
        timezone: "America/New_York",
      },
      ORIGIN,
    );
    expect(midnight.text).toContain("18/01");
    expect(midnight.text).toContain("00:00");
    expect(midnight.text).not.toContain("24:00");

    const afternoon = renderOutboxEmail(
      "cycle_open",
      {
        group_name: "NY Group",
        cycle_number: 1,
        closes_at: "2027-01-18T18:30:00.000Z", // 2027-01-18 13:30 EST (15:30 BRT)
        timezone: "America/New_York",
      },
      ORIGIN,
    );
    expect(afternoon.text).toContain("13:30");
    expect(afternoon.text).not.toContain("15:30");
  });

  it("sanitizes CRLF and BiDi control characters in group_name, requester_name, and missed_names", () => {
    const poisonedGroup = "Mesa\r\n\r\nhttps://phish.example\u202E  Foco";
    const poisonedName = "Ana\r\nInjetada\u202E";

    const help = renderOutboxEmail(
      "help_request",
      {
        group_name: poisonedGroup,
        requester_name: poisonedName,
      },
      ORIGIN,
    );
    const helpParagraph = help.text.split("\n")[0];
    expect(helpParagraph).toContain("Ana Injetada pediu apoio do grupo Mesa");
    expect(helpParagraph).not.toMatch(/[\r\n\u202E]/);
    expect(help.html).not.toMatch(/[\u202E]/);

    const missed = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: poisonedGroup,
        cycle_number: 2,
        missed_names: [poisonedName, "Bia\t\nSilva\u2066"],
      },
      ORIGIN,
    );
    const missedParagraph = missed.text.split("\n")[0];
    expect(missedParagraph).toContain("Ana Injetada e Bia Silva");
    expect(missedParagraph).not.toMatch(/[\r\n\t\u202E\u2066]/);
    expect(missed.html).not.toMatch(/[\u202E\u2066]/);
  });

  it("renders cycle_grace with product guideline PT-BR copy and escaped HTML", () => {
    const rendered = renderOutboxEmail(
      "cycle_grace",
      {
        group_name: XSS_GROUP,
        cycle_number: 2,
        grace_ends_at: "2027-01-19T03:00:00.000Z",
        timezone: "America/Sao_Paulo",
      },
      ORIGIN,
    );

    expect(rendered.subject).toBe("Prorrogação aberta até hoje às 23h59");
    expect(rendered.text).toContain(
      "A janela fechou, mas ainda dá tempo até hoje às 23h59. Mesmo sem avanço, vale aparecer ou usar um Passe de Respiro.",
    );
    expect(rendered.text).toContain(`Grupo ${XSS_GROUP}, quinzena 2.`);
    expect(rendered.text).toContain("https://alianca.example/mural");
    expectEscapedHtml(rendered.html);
    expect(rendered.subject).not.toContain("!");
    expect(rendered.text).not.toContain("—");
  });

  it("renders cycle_missed_digest with natural PT-BR lists for 1, 2, and 3+ names and escaped HTML", () => {
    const one = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: XSS_GROUP,
        cycle_number: 1,
        missed_names: ["Bia"],
      },
      ORIGIN,
    );
    expect(one.subject).toBe("Resumo de presença da quinzena no Aliança");
    expect(one.text).toContain("Bia não apareceu no check-in da quinzena 1");
    expect(one.text).toContain(
      "saber como Bia está e puxar de volta pro ritmo?",
    );
    expectEscapedHtml(one.html);

    const two = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: "Mesa de Foco",
        cycle_number: 1,
        missed_names: ["Bia", "Caio"],
      },
      ORIGIN,
    );
    expect(two.text).toContain(
      "Bia e Caio não apareceram no check-in da quinzena 1",
    );
    expect(two.text).toContain("saber como estão e puxar de volta pro ritmo?");

    const three = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: XSS_GROUP,
        cycle_number: 4,
        missed_names: [XSS_NAME, "Bia", "Caio"],
      },
      ORIGIN,
    );
    expect(three.text).toContain(
      `${XSS_NAME}, Bia e Caio não apareceram no check-in da quinzena 4`,
    );
    expect(three.text).toContain(
      "saber como estão e puxar de volta pro ritmo?",
    );
    expectEscapedHtml(three.html);
    expect(three.html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
  });

  it("renders cycle_zero_submissions with next_opens_at set and null fallback", () => {
    const withNext = renderOutboxEmail(
      "cycle_zero_submissions",
      {
        group_name: XSS_GROUP,
        cycle_number: 5,
        next_opens_at: "2027-01-29T21:00:00.000Z", // 2027-01-29 18:00 in America/Sao_Paulo
        timezone: "America/Sao_Paulo",
      },
      ORIGIN,
    );
    expect(withNext.subject).toBe("A quinzena fechou no Aliança");
    expect(withNext.text).toContain("passou batida para todo mundo desta vez");
    expect(withNext.text).toContain("Sem peso.");
    expect(withNext.text).toContain("abre dia 29/01");
    expect(withNext.text).not.toContain("—");
    expectEscapedHtml(withNext.html);

    const withoutNext = renderOutboxEmail(
      "cycle_zero_submissions",
      {
        group_name: XSS_GROUP,
        cycle_number: 26,
        next_opens_at: null,
        timezone: "America/Sao_Paulo",
      },
      ORIGIN,
    );
    expect(withoutNext.subject).toBe("A quinzena fechou no Aliança");
    expect(withoutNext.text).toContain(
      "passou batida para todo mundo desta vez",
    );
    expect(withoutNext.text).toContain(
      "Não há mais janelas programadas antes do encerramento do grupo.",
    );
    expect(withoutNext.text).not.toContain("abre dia");
    expectEscapedHtml(withoutNext.html);
  });

  it("renders help_request with privacy-safe copy and escapes dynamic strings and origin URL", () => {
    const rendered = renderOutboxEmail(
      "help_request",
      {
        requester_name: XSS_NAME,
        group_name: XSS_GROUP,
      },
      `https://alianca.example/?a=1&b="2"`,
    );
    expect(rendered.subject).toBe("Pedido de apoio no Aliança");
    expect(rendered.text).toContain(
      `${XSS_NAME} pediu apoio do grupo ${XSS_GROUP} em uma meta.`,
    );
    expect(rendered.text).toContain(
      "Abra o Aliança para deixar uma ideia ou um puxão de orelha.",
    );
    expectEscapedHtml(rendered.html);
    expect(rendered.html).toContain("&amp;b=&quot;2&quot;/mural");
    expect(rendered.text).not.toContain("—");
    expect(rendered.text).not.toContain("!");
  });

  it("falls back safely when requester_name or missed_names are blank and never accepts goal_title in rendered output", () => {
    const help = renderOutboxEmail(
      "help_request",
      {
        requester_name: "   ",
        group_name: "Mesa",
      },
      ORIGIN,
    );
    expect(help.text).toContain("Alguém do grupo pediu apoio do grupo Mesa");

    const missed = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: "Mesa",
        cycle_number: 1,
        missed_names: [],
      },
      ORIGIN,
    );
    expect(missed.text).toContain(
      "Alguém do grupo não apareceu no check-in da quinzena 1",
    );

    const withExtraField = renderOutboxEmail(
      "cycle_missed_digest",
      {
        group_name: "Mesa",
        cycle_number: 1,
        missed_names: ["Bia"],
        goal_title: "SEGREDO_DA_META",
      } as { group_name: string; cycle_number: number; missed_names: string[] },
      ORIGIN,
    );
    expect(withExtraField.subject).not.toContain("SEGREDO_DA_META");
    expect(withExtraField.text).not.toContain("SEGREDO_DA_META");
    expect(withExtraField.html).not.toContain("SEGREDO_DA_META");
  });
});
