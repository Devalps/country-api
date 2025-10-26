import express from "express";
import mysql from "mysql2/promise";
import fetch from "node-fetch";
import dotenv from "dotenv";
import { createCanvas } from "@napi-rs/canvas";
import fs from "fs";

dotenv.config();
const app = express();
app.use(express.json());

const db = await mysql.createConnection({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASS || "",
  database: process.env.DB_NAME || "country_api",
});

// ✅ Create table if not exists
await db.execute(`
  CREATE TABLE IF NOT EXISTS countries (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) UNIQUE,
    capital VARCHAR(255),
    region VARCHAR(255),
    population BIGINT,
    currency_code VARCHAR(10),
    exchange_rate FLOAT,
    estimated_gdp FLOAT,
    flag_url TEXT,
    last_refreshed_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

let lastRefreshedAt = null;

// ✅ Refresh countries
app.post("/countries/refresh", async (req, res) => {
  try {
    const countryRes = await fetch(
      "https://restcountries.com/v2/all?fields=name,capital,region,population,flag,currencies"
    );
    const countries = await countryRes.json();

    const exchangeRes = await fetch("https://open.er-api.com/v6/latest/USD");
    const exchangeData = await exchangeRes.json();
    const rates = exchangeData.rates;

    const random = (min, max) =>
      Math.floor(Math.random() * (max - min + 1)) + min;

    for (const c of countries) {
      const currency =
        c.currencies && c.currencies.length > 0 ? c.currencies[0].code : null;
      const rate = currency && rates[currency] ? rates[currency] : null;
      const gdp =
        rate && c.population ? (c.population * random(1000, 2000)) / rate : 0;

      await db.execute(
        `
        INSERT INTO countries (name, capital, region, population, currency_code, exchange_rate, estimated_gdp, flag_url, last_refreshed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          capital = VALUES(capital),
          region = VALUES(region),
          population = VALUES(population),
          currency_code = VALUES(currency_code),
          exchange_rate = VALUES(exchange_rate),
          estimated_gdp = VALUES(estimated_gdp),
          flag_url = VALUES(flag_url),
          last_refreshed_at = NOW()
      `,
        [c.name, c.capital || "", c.region || "", c.population || 0, currency, rate, gdp, c.flag]
      );
    }

    const [rows] = await db.query("SELECT COUNT(*) AS total FROM countries");
    lastRefreshedAt = new Date();

    // ✅ Generate summary image
    const canvas = createCanvas(800, 400);
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#1a1a1a";
    ctx.fillRect(0, 0, 800, 400);
    ctx.fillStyle = "#fff";
    ctx.font = "24px Arial";
    ctx.fillText("🌍 Country Summary", 280, 50);
    ctx.font = "18px Arial";
    ctx.fillText(`Total Countries: ${rows[0].total}`, 50, 100);
    ctx.fillText(`Last Refresh: ${lastRefreshedAt.toISOString()}`, 50, 140);

    const [topCountries] = await db.query(
      "SELECT name, estimated_gdp FROM countries ORDER BY estimated_gdp DESC LIMIT 5"
    );
    ctx.fillText("Top 5 by GDP:", 50, 200);
    topCountries.forEach((c, i) => {
      ctx.fillText(`${i + 1}. ${c.name} - ${c.estimated_gdp.toFixed(2)}`, 70, 230 + i * 30);
    });

    const buffer = canvas.toBuffer("image/png");
    fs.writeFileSync("cache_summary.png", buffer);

    res.json({ message: "Countries refreshed successfully!" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ✅ GET all countries
app.get("/countries", async (req, res) => {
  try {
    const { region, currency, sort } = req.query;
    let query = "SELECT * FROM countries WHERE 1=1";
    const params = [];

    if (region) {
      query += " AND region = ?";
      params.push(region);
    }
    if (currency) {
      query += " AND currency_code = ?";
      params.push(currency);
    }
    if (sort === "gdp_desc") query += " ORDER BY estimated_gdp DESC";
    if (sort === "gdp_asc") query += " ORDER BY estimated_gdp ASC";

    const [rows] = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ✅ GET one country
app.get("/countries/:name", async (req, res) => {
  try {
    const [rows] = await db.query("SELECT * FROM countries WHERE name = ?", [
      req.params.name,
    ]);
    if (rows.length === 0)
      return res.status(404).json({ error: "Country not found" });
    res.json(rows[0]);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ✅ Delete country
app.delete("/countries/:name", async (req, res) => {
  try {
    const [rows] = await db.query("DELETE FROM countries WHERE name = ?", [
      req.params.name,
    ]);
    if (rows.affectedRows === 0)
      return res.status(404).json({ error: "Country not found" });
    res.json({ message: "Country deleted successfully" });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ✅ Status
app.get("/status", async (req, res) => {
  const [rows] = await db.query("SELECT COUNT(*) AS total FROM countries");
  res.json({
    total_countries: rows[0].total,
    last_refreshed_at: lastRefreshedAt,
  });
});

// ✅ Image route
app.get("/countries/image", (req, res) => {
  if (!fs.existsSync("cache_summary.png")) {
    return res.status(404).json({ error: "Summary image not found" });
  }
  res.sendFile(`${process.cwd()}/cache_summary.png`);
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`✅ Server running on port ${PORT}`));

