/** @jsxImportSource preact */
import { Button, Page, Row, render, Spacer, Stack, Text, useState } from "magic";

type Op = "+" | "-" | "*" | "/";

function compute(a: number, op: Op, b: number): number {
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? Number.NaN : a / b;
  }
}

const format = (n: number): string => (Number.isFinite(n) ? String(Math.round(n * 1e10) / 1e10) : "Error");

function App() {
  const [display, setDisplay] = useState("0");
  const [acc, setAcc] = useState(null as number | null);
  const [op, setOp] = useState(null as Op | null);
  const [fresh, setFresh] = useState(true);

  const digit = (d: string) => {
    setDisplay(fresh || display === "0" ? d : display + d);
    setFresh(false);
  };

  const decimal = () => {
    if (fresh) {
      setDisplay("0.");
      setFresh(false);
    } else if (!display.includes(".")) setDisplay(`${display}.`);
  };

  const choose = (next: Op) => {
    if (acc !== null && op !== null && !fresh) {
      const result = compute(acc, op, Number(display));
      setAcc(result);
      setDisplay(format(result));
    } else setAcc(Number(display));
    setOp(next);
    setFresh(true);
  };

  const equals = () => {
    if (acc === null || op === null) return;
    const result = compute(acc, op, Number(display));
    setDisplay(format(result));
    setAcc(null);
    setOp(null);
    setFresh(true);
  };

  const clear = () => {
    setDisplay("0");
    setAcc(null);
    setOp(null);
    setFresh(true);
  };

  return (
    <Page title="Calculator">
      <Text>
        <span aria-live="polite">{display}</span>
      </Text>
      <Stack gap={6}>
        <Row gap={6}>
          <Button variant="danger" onClick={clear}>
            C
          </Button>
          <Spacer />
          <Button onClick={() => choose("/")}>÷</Button>
          <Button onClick={() => choose("*")}>×</Button>
        </Row>
        <Row gap={6}>
          <Button onClick={() => digit("7")}>7</Button>
          <Button onClick={() => digit("8")}>8</Button>
          <Button onClick={() => digit("9")}>9</Button>
          <Button onClick={() => choose("-")}>−</Button>
        </Row>
        <Row gap={6}>
          <Button onClick={() => digit("4")}>4</Button>
          <Button onClick={() => digit("5")}>5</Button>
          <Button onClick={() => digit("6")}>6</Button>
          <Button onClick={() => choose("+")}>+</Button>
        </Row>
        <Row gap={6}>
          <Button onClick={() => digit("1")}>1</Button>
          <Button onClick={() => digit("2")}>2</Button>
          <Button onClick={() => digit("3")}>3</Button>
          <Button variant="primary" onClick={equals}>
            =
          </Button>
        </Row>
        <Row gap={6}>
          <Button onClick={() => digit("0")}>0</Button>
          <Button onClick={decimal}>.</Button>
        </Row>
      </Stack>
    </Page>
  );
}

render(App);
