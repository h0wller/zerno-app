// Layout/navigation tests exercising the full delivery rail need an available
// drinks category even when the live/test catalogue temporarily has no drinks.
// Preserve every other catalogue item and every original assertion.
export async function useActiveDeliveryDrinks(page) {
  await page.route('**/api/dmenu', async route => {
    const response = await route.fetch();
    const body = await response.json();
    const items = body.items || [];
    if (!items.some(item => item.cat === 'drinks' && Boolean(item.on))) {
      items.push({
        id: 'layout-fixture-drink',
        section: 'delivery',
        cat: 'drinks',
        name: 'Холодный чай',
        desc: 'Чёрный чай с лимоном',
        comp: [],
        vol: '500 мл',
        price: '250',
        opts: [],
        on: true,
      });
    }
    await route.fulfill({ response, json: { ...body, items } });
  });
}
