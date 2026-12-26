package com.dokxo.voztv;

/** Corre los enchufes en la PC para que test/eco.py haga de Echo. */
public final class Banco {
    public static void main(String[] a) throws Exception {
        new Wemo(new String[] {"HBO", "A & B"}, Integer.parseInt(a[0]), new Wemo.Oyente() {
            @Override public boolean orden(int n, boolean si) {
                System.out.println("ORDEN " + n + " " + si);
                return true;
            }
            @Override public void registro(String l) { System.out.println(l); }
        }).iniciar();
    }
}
