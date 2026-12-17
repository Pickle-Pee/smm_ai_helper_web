import { expect, test } from "@playwright/test";

for (const [path, autocomplete] of [
  ["/login", "current-password"],
  ["/register", "new-password"],
  ["/verify-email", "current-password"],
  ["/reset-password", "new-password"],
]) {
  test("PWD-011 keyboard and private password lifetime on " + path, async ({ page }) => {
    const secret = "Тест 🔒 " + crypto.randomUUID();
    let leaked = false;
    let writes = 0;
    page.on("console", message => { leaked ||= message.text().includes(secret); });
    page.on("request", request => {
      leaked ||= decodeURIComponent(request.url()).includes(secret) || !!request.postData()?.includes(secret);
      if (request.method() === "POST") writes++;
    });
    await page.setViewportSize({ width: 320, height: 640 });
    const proof = path === "/verify-email" || path === "/reset-password";
    await page.goto(path + (proof ? "#t=" + "A".repeat(43) : ""));
    const field = page.locator("input[name=password]");
    await expect(field).toHaveAttribute("type", "password");
    await field.fill(secret);
    const original = await field.elementHandle();
    await field.press("Tab");
    const show = page.getByRole("button", { name: "Показать пароль" });
    await expect(show).toBeFocused();
    await expect(show).toHaveAttribute("aria-controls", (await field.getAttribute("id"))!);
    await page.keyboard.press("Space");
    await expect(field).toHaveAttribute("type", "text");
    await expect(field).toHaveAttribute("autocomplete", autocomplete);
    await expect(field).toHaveAttribute("spellcheck", "false");
    await page.keyboard.press("Enter");
    await expect(field).toHaveAttribute("type", "password");
    expect(await field.evaluate((el, node) => el === node, original)).toBe(true);
    expect(await field.inputValue() === secret).toBe(true);
    await show.click();
    await expect(page.getByRole("button", { name: "Скрыть пароль" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.keyboard.press("Tab");
    await expect(field).toHaveAttribute("type", "password");
    await show.click();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("type", "password");
    expect(await page.evaluate(value => [location.href, document.body.innerText, JSON.stringify(history.state),
      JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(item => item.includes(value)), secret)).toBe(false);
    expect(leaked).toBe(false);
    expect(writes).toBe(0);
  });
}
